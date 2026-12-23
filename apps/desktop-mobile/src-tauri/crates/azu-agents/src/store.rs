//! A profile's connections, in `agent-access.json` beside its database. Only the SHA-256 of a
//! token is kept: the token is 256 random bits, so a slow password hash would add nothing.

use std::io::Write;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::tools::Level;

pub const FILE: &str = "agent-access.json";
pub const MAX_CONNECTIONS: usize = 10;
const MAX_ACTIVITY: usize = 30;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub id: String,
    pub name: String,
    pub level: Level,
    pub token_hash: String,
    pub created_ms: i64,
    pub last_used_ms: Option<i64>,
}

/// How a logged call ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    /// The app took it and has not answered yet.
    Started,
    Done,
    Failed,
    /// It may or may not have been applied.
    Unknown,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub at_ms: i64,
    pub connection: String,
    pub tool: String,
    pub outcome: Outcome,
    /// Finds the entry again when the call ends.
    pub call: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessFile {
    pub enabled: bool,
    pub connections: Vec<Connection>,
    /// Newest first. Names of tools only, never what was in them.
    pub activity: Vec<Activity>,
}

impl AccessFile {
    /// A missing file means off. A damaged one is an error, so nothing is allowed by mistake.
    pub fn load(dir: &Path) -> Result<Self, String> {
        match std::fs::read(dir.join(FILE)) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| "The assistant access file is damaged.".to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e.to_string()),
        }
    }

    /// Temp file, fsync, rename: a crash keeps the old file or the new one.
    pub fn save(&self, dir: &Path) -> Result<(), String> {
        let tmp = dir.join(format!("{FILE}.tmp"));
        let write = || -> std::io::Result<()> {
            let mut f = std::fs::File::create(&tmp)?;
            f.write_all(&serde_json::to_vec_pretty(self)?)?;
            f.sync_all()?;
            drop(f);
            std::fs::rename(&tmp, dir.join(FILE))
        };
        write().map_err(|e| e.to_string())
    }

    pub fn by_token(&self, token: &str) -> Option<&Connection> {
        let hash = token_hash(token);
        self.connections.iter().find(|c| c.token_hash == hash)
    }

    /// Returns the new connection's token, which is shown once and not kept.
    pub fn add(
        &mut self,
        name: &str,
        level: Level,
        now_ms: i64,
    ) -> Result<(String, String), String> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
            return Err("A connection name has 1 to 40 characters.".into());
        }
        if self.connections.iter().any(|c| c.name == name) {
            return Err("There is already a connection with that name.".into());
        }
        if self.connections.len() >= MAX_CONNECTIONS {
            return Err("Revoke a connection before adding another.".into());
        }
        let id = random_hex(8)?;
        let token = format!("qlt_{}", random_hex(32)?);
        self.connections.push(Connection {
            id: id.clone(),
            name: name.to_string(),
            level,
            token_hash: token_hash(&token),
            created_ms: now_ms,
            last_used_ms: None,
        });
        Ok((id, token))
    }

    /// Logs a call. False, and nothing changed, when the connection is gone.
    pub fn record(
        &mut self,
        connection_id: &str,
        tool: &str,
        call: &str,
        outcome: Outcome,
        now_ms: i64,
    ) -> bool {
        let Some(c) = self.connections.iter_mut().find(|c| c.id == connection_id) else {
            return false;
        };
        c.last_used_ms = Some(now_ms);
        let connection = c.name.clone();
        self.activity.insert(
            0,
            Activity {
                at_ms: now_ms,
                connection,
                tool: tool.to_string(),
                outcome,
                call: call.to_string(),
            },
        );
        self.activity.truncate(MAX_ACTIVITY);
        true
    }

    /// False when the entry has left the list.
    pub fn settle(&mut self, call: &str, outcome: Outcome) -> bool {
        let found = self.activity.iter_mut().find(|a| a.call == call);
        found.map(|a| a.outcome = outcome).is_some()
    }
}

pub fn token_hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub(crate) fn random_hex(bytes: usize) -> Result<String, String> {
    let mut b = vec![0u8; bytes];
    getrandom::fill(&mut b).map_err(|e| e.to_string())?;
    Ok(hex::encode(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_hash_of_a_token_is_written() {
        let tmp = tempfile::tempdir().unwrap();
        let mut f = AccessFile::default();
        let (_, token) = f.add("Claude", Level::Edit, 1).unwrap();
        f.save(tmp.path()).unwrap();
        let text = std::fs::read_to_string(tmp.path().join(FILE)).unwrap();
        assert!(!text.contains(&token) && !text.contains(&token[4..]));
        let back = AccessFile::load(tmp.path()).unwrap();
        assert_eq!(back.by_token(&token).unwrap().name, "Claude");
        assert!(back.by_token("qlt_nope").is_none());
    }

    #[test]
    fn missing_is_off_and_damaged_is_an_error() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(!AccessFile::load(tmp.path()).unwrap().enabled);
        std::fs::write(tmp.path().join(FILE), b"{oops").unwrap();
        assert!(AccessFile::load(tmp.path()).is_err());
    }

    #[test]
    fn names_are_checked_and_activity_is_bounded() {
        let mut f = AccessFile::default();
        assert!(f.add(" ", Level::Read, 1).is_err());
        assert!(f.add("a\nb", Level::Read, 1).is_err());
        let (id, _) = f.add("A", Level::Read, 1).unwrap();
        assert!(f.add("A", Level::Read, 1).is_err());
        for i in 0..100 {
            assert!(f.record(&id, "get_day", "c", Outcome::Done, i));
        }
        assert_eq!(f.activity.len(), MAX_ACTIVITY);
        assert_eq!(f.connections[0].last_used_ms, Some(99));
        assert!(!f.record("gone", "get_day", "c", Outcome::Done, 1));
    }
}
