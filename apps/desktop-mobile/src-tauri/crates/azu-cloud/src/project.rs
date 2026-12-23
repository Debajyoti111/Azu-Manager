//! A person's own Supabase or Firebase project as the store (docs/BYO_STORAGE.md): what they
//! paste, checked at the edge, the sign-in session, and the self-test both backends share.
//!
//! Only public identifiers are kept in a [`Project`]. The access rules in the project, not the
//! key, protect the rows, and everything stored is encrypted before it arrives.

use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use ureq::Body;
use ureq::http::Response;
use zeroize::Zeroizing;

use crate::cloud_sync::Retry;
use crate::drive::{TokenSource, transport_error};
use crate::{BlobId, Cancel, CloudError, CloudStore, Kind, crypto};

/// Where the data lives. Safe to show, copy to another device and log: no secret is in it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "provider", rename_all = "lowercase", deny_unknown_fields)]
pub enum Project {
    Supabase {
        /// `https://<ref>.supabase.co`, nothing after the host.
        url: String,
        /// The publishable (or legacy anon) key.
        key: String,
    },
    Firebase {
        #[serde(rename = "apiKey")]
        api_key: String,
        #[serde(rename = "projectId")]
        project_id: String,
    },
}

fn bad(message: &str) -> CloudError {
    CloudError::Setup(message.into())
}

const SECRET_KEY: &str = "That is a Supabase secret key. It can read and change everything in the \
     project, so Questline will not use or keep it. Paste the publishable key \
     (sb_publishable_…) from Project Settings, API Keys.";

impl Project {
    /// The same project, whatever key it is reached with.
    pub fn same_place(&self, other: &Project) -> bool {
        match (self, other) {
            (Project::Supabase { url: a, .. }, Project::Supabase { url: b, .. }) => a == b,
            (Project::Firebase { project_id: a, .. }, Project::Firebase { project_id: b, .. }) => {
                a == b
            }
            _ => false,
        }
    }

    pub fn name(&self) -> &'static str {
        match self {
            Project::Supabase { .. } => "Supabase",
            Project::Firebase { .. } => "Firebase",
        }
    }

    /// Checks pasted or received values and returns them in their one stored form.
    pub fn checked(&self) -> Result<Project, CloudError> {
        match self {
            Project::Supabase { url, key } => {
                let reference = supabase_ref(url)?;
                Ok(Project::Supabase {
                    url: format!("https://{reference}.supabase.co"),
                    key: supabase_key(key.trim(), &reference)?,
                })
            }
            Project::Firebase {
                api_key,
                project_id,
            } => {
                let (api_key, project_id) = (api_key.trim(), project_id.trim());
                let key_ok = api_key.len() == 39
                    && api_key.starts_with("AIza")
                    && api_key.bytes().all(is_token_byte);
                if !key_ok {
                    return Err(bad(
                        "The API key starts with AIza and is 39 characters long.",
                    ));
                }
                let id_ok = (6..=30).contains(&project_id.len())
                    && project_id.starts_with(|c: char| c.is_ascii_lowercase())
                    && !project_id.ends_with('-')
                    && project_id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
                if !id_ok {
                    return Err(bad(
                        "The project ID is 6 to 30 lowercase letters, digits and hyphens.",
                    ));
                }
                Ok(Project::Firebase {
                    api_key: api_key.into(),
                    project_id: project_id.into(),
                })
            }
        }
    }
}

fn is_token_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')
}

/// The 20-character project ref, from a URL with nothing but the Supabase host.
fn supabase_ref(url: &str) -> Result<String, CloudError> {
    let refused = || {
        bad(
            "The project URL looks like https://abcdefghijklmnopqrst.supabase.co. Custom domains and self-hosted projects are not supported.",
        )
    };
    let rest = url.trim().strip_prefix("https://").ok_or_else(refused)?;
    let host = rest.strip_suffix('/').unwrap_or(rest);
    let reference = host.strip_suffix(".supabase.co").ok_or_else(refused)?;
    let ok = reference.len() == 20
        && reference
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    ok.then(|| reference.to_owned()).ok_or_else(refused)
}

/// Accepts only keys that are safe to hold in an app. The key is never echoed in an error.
fn supabase_key(key: &str, reference: &str) -> Result<String, CloudError> {
    if key.starts_with("sb_secret_") {
        return Err(bad(SECRET_KEY));
    }
    if let Some(rest) = key.strip_prefix("sb_publishable_") {
        if (10..=200).contains(&rest.len()) && rest.bytes().all(is_token_byte) {
            return Ok(key.into());
        }
    } else if let Some(claims) = jwt_claims(key) {
        match claims["role"].as_str() {
            Some("service_role") => return Err(bad(SECRET_KEY)),
            Some("anon") if claims["ref"].as_str() == Some(reference) => return Ok(key.into()),
            Some("anon") => return Err(bad("That key belongs to another Supabase project.")),
            _ => {}
        }
    }
    Err(bad(
        "Paste the publishable key (it starts with sb_publishable_) from Project Settings, API Keys.",
    ))
}

fn jwt_claims(token: &str) -> Option<serde_json::Value> {
    if token.len() > 2048 {
        return None;
    }
    let mut parts = token.split('.');
    let (_, claims, _, None) = (parts.next()?, parts.next()?, parts.next()?, parts.next()) else {
        return None;
    };
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(claims).ok()?).ok()
}

/// What a sign-in or a refresh returns.
pub struct Grant {
    pub access: Zeroizing<String>,
    /// Supabase replaces this on every use: it must be saved before `access` is used.
    pub refresh: Zeroizing<String>,
    pub expires_in: Duration,
    pub user_id: String,
    pub email: String,
}

impl Grant {
    /// Checks a sign-in answer. The user id goes into paths and queries.
    pub(crate) fn new(
        access: Option<&str>,
        refresh: Option<&str>,
        expires_in: u64,
        user_id: Option<&str>,
        email: Option<&str>,
    ) -> Result<Grant, CloudError> {
        let token = |t: Option<&str>| {
            t.filter(|t| {
                !t.is_empty() && t.len() <= 8192 && t.bytes().all(|b| b.is_ascii_graphic())
            })
            .map(|t| Zeroizing::new(t.to_owned()))
        };
        let user_id =
            user_id.filter(|u| !u.is_empty() && u.len() <= 128 && u.bytes().all(is_token_byte));
        let (Some(access), Some(refresh), Some(user_id)) = (token(access), token(refresh), user_id)
        else {
            return Err(CloudError::Protocol("unreadable sign-in answer".into()));
        };
        Ok(Grant {
            access,
            refresh,
            expires_in: Duration::from_secs(expires_in.clamp(60, 86_400)),
            user_id: user_id.into(),
            email: email.unwrap_or_default().chars().take(254).collect(),
        })
    }
}

/// Where a session is kept between requests. The app seals the refresh token on disk.
pub trait Vault: Send + Sync {
    fn access(&self) -> Option<(Zeroizing<String>, Instant)>;
    fn set_access(&self, access: Option<(Zeroizing<String>, Instant)>);
    fn refresh_token(&self) -> Result<Zeroizing<String>, CloudError>;
    /// Must be durable when it returns: the old token is already spent.
    fn save_refresh_token(&self, token: &str) -> Result<(), CloudError>;
}

impl<V: Vault + ?Sized> Vault for Arc<V> {
    fn access(&self) -> Option<(Zeroizing<String>, Instant)> {
        (**self).access()
    }
    fn set_access(&self, access: Option<(Zeroizing<String>, Instant)>) {
        (**self).set_access(access);
    }
    fn refresh_token(&self) -> Result<Zeroizing<String>, CloudError> {
        (**self).refresh_token()
    }
    fn save_refresh_token(&self, token: &str) -> Result<(), CloudError> {
        (**self).save_refresh_token(token)
    }
}

type Refresh = Box<dyn Fn(&str, &Cancel) -> Result<Grant, CloudError> + Send + Sync>;

/// Access tokens for one signed-in person, refreshed when they run out.
pub struct ProjectTokens<V> {
    vault: V,
    user_id: String,
    refresh: Refresh,
}

impl<V: Vault> ProjectTokens<V> {
    pub fn new(
        vault: V,
        user_id: impl Into<String>,
        refresh: impl Fn(&str, &Cancel) -> Result<Grant, CloudError> + Send + Sync + 'static,
    ) -> Self {
        ProjectTokens {
            vault,
            user_id: user_id.into(),
            refresh: Box::new(refresh),
        }
    }
}

impl<V: Vault> TokenSource for ProjectTokens<V> {
    fn token(&self, cancel: &Cancel) -> Result<String, CloudError> {
        if let Some((token, until)) = self.vault.access()
            && Instant::now() < until
        {
            return Ok(token.to_string());
        }
        cancel.check()?;
        let old = self.vault.refresh_token()?;
        let grant = (self.refresh)(&old, cancel)?;
        if grant.user_id != self.user_id {
            return Err(CloudError::Unauthorized);
        }
        if grant.refresh != old {
            self.vault.save_refresh_token(&grant.refresh)?;
        }
        let until = Instant::now() + grant.expires_in.saturating_sub(Duration::from_secs(60));
        self.vault.set_access(Some((grant.access.clone(), until)));
        Ok(grant.access.to_string())
    }

    fn rejected(&self, _token: &str) {
        self.vault.set_access(None);
    }
}

/// Who gets further than a correct setup lets them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Exposure {
    /// Someone with only the project's public key.
    Strangers,
    /// Someone signed in to the project under another account.
    OtherAccounts,
}

/// A backend in a project the person controls, so its access rules have to be checked.
pub trait ProjectStore: CloudStore {
    /// Tries what must be refused against the test blob `id` and its test profile: reading,
    /// adding and deleting without a sign-in, and reading and adding under another account.
    fn exposed(&self, id: &BlobId, cancel: &Cancel) -> Result<Option<Exposure>, CloudError>;

    /// Removes what [`self_test`] wrote, the blob and the profile.
    fn forget_test(&self, id: &BlobId, cancel: &Cancel) -> Result<(), CloudError>;
}

/// Writes a blob and a profile, reads them back and tries what others must not be able to.
/// Sync stays off unless the first works and nothing of the second does.
pub fn self_test(
    store: &dyn ProjectStore,
    cancel: &Cancel,
    retry: &Retry,
) -> Result<(), CloudError> {
    const PROFILE: &str = "questline.selftest";
    let id = BlobId {
        profile_id: crypto::new_id()?,
        device_id: crypto::new_id()?,
        kind: Kind::Device,
        seq: 0,
    };
    let body = b"questline self-test";
    let checked = (|| {
        retry.run(cancel, || store.put(&id, body, cancel))?;
        let back = retry.run(cancel, || {
            store.list_after(&id.profile_id, &id.device_id, id.kind, None, 1, cancel)
        })?;
        if back.first().is_none_or(|(_, b)| b != body) {
            return Err(bad(
                "The project did not return what was just written to it. Run the setup script again.",
            ));
        }
        retry.run(cancel, || {
            store.register_profile(&id.profile_id, PROFILE, cancel)
        })?;
        retry.run(cancel, || store.find_profiles(PROFILE, cancel))?;
        match retry.run(cancel, || store.exposed(&id, cancel))? {
            None => Ok(()),
            Some(Exposure::Strangers) => Err(bad(
                "Anyone with the project key can read or change your rows, so sync stays off. Run the setup script (SQL or rules) from Developer options again, then try once more.",
            )),
            Some(Exposure::OtherAccounts) => Err(bad(
                "Anyone who signs up to this project can read or add to other accounts' rows, so sync stays off. Run the setup script (SQL or rules) from Developer options again, then try once more.",
            )),
        }
    })();
    // Also after a failure: a write whose answer was lost is still there.
    let removed = retry.run(cancel, || store.forget_test(&id, cancel));
    checked.and(removed)
}

/// One answer from a project, read within a size limit.
pub(crate) struct Answer {
    pub status: u16,
    pub retry_after: Option<Duration>,
    pub body: Vec<u8>,
}

impl Answer {
    pub fn read(
        response: Result<Response<Body>, ureq::Error>,
        limit: u64,
    ) -> Result<Answer, CloudError> {
        let mut res = response.map_err(transport_error)?;
        let retry_after = res
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<u64>().ok())
            .map(Duration::from_secs);
        let status = res.status().as_u16();
        let body = res
            .body_mut()
            .with_config()
            .limit(limit)
            .read_to_vec()
            .map_err(transport_error)?;
        Ok(Answer {
            status,
            retry_after,
            body,
        })
    }

    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn json<D: for<'de> Deserialize<'de>>(&self) -> Result<D, CloudError> {
        serde_json::from_slice(&self.body)
            .map_err(|_| CloudError::Protocol("unreadable JSON".into()))
    }

    /// The statuses that mean the same everywhere.
    pub fn common_error(&self) -> CloudError {
        match self.status {
            408 => CloudError::Timeout,
            429 => CloudError::RateLimited {
                retry_after: self.retry_after,
            },
            500..=599 => CloudError::Server(self.status.to_string()),
            code => CloudError::Protocol(format!("status {code}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    const REF: &str = "abcdefghijklmnopqrst";

    fn supabase(url: &str, key: &str) -> Result<Project, CloudError> {
        Project::Supabase {
            url: url.into(),
            key: key.into(),
        }
        .checked()
    }

    fn jwt(claims: serde_json::Value) -> String {
        format!("e30.{}.sig", URL_SAFE_NO_PAD.encode(claims.to_string()))
    }

    #[test]
    fn only_supabase_project_hosts_are_accepted() {
        let key = "sb_publishable_0123456789abcdef";
        let got = supabase(&format!(" https://{REF}.supabase.co/ "), key).unwrap();
        assert_eq!(
            got,
            Project::Supabase {
                url: format!("https://{REF}.supabase.co"),
                key: key.into()
            }
        );
        for bad in [
            format!("http://{REF}.supabase.co"),
            format!("https://{REF}.supabase.co.evil.test"),
            format!("https://{REF}.supabase.co/rest"),
            format!("https://user@{REF}.supabase.co"),
            format!("https://{REF}.supabase.co?x=1"),
            "https://short.supabase.co".into(),
            "https://127.0.0.1".into(),
            "https://db.example.com".into(),
        ] {
            assert!(supabase(&bad, key).is_err(), "{bad}");
        }
    }

    #[test]
    fn secret_and_service_keys_are_refused_without_being_repeated() {
        let url = format!("https://{REF}.supabase.co");
        for key in [
            "sb_secret_0123456789abcdef".to_owned(),
            jwt(serde_json::json!({ "role": "service_role", "ref": REF })),
        ] {
            let e = supabase(&url, &key).unwrap_err().to_string();
            assert!(e.contains("secret key"), "{e}");
            assert!(!e.contains(&key));
        }
        assert!(
            supabase(
                &url,
                &jwt(serde_json::json!({ "role": "anon", "ref": REF }))
            )
            .is_ok()
        );
        for claims in [
            serde_json::json!({ "role": "anon", "ref": "zzzzzzzzzzzzzzzzzzzz" }),
            serde_json::json!({ "role": "authenticated", "ref": REF }),
        ] {
            assert!(supabase(&url, &jwt(claims)).is_err());
        }
        for key in [
            "",
            "sb_publishable_",
            "sb_publishable_has space here",
            "abc",
        ] {
            assert!(supabase(&url, key).is_err(), "{key}");
        }
    }

    #[test]
    fn firebase_values_are_checked() {
        let check = |api_key: &str, project_id: &str| {
            Project::Firebase {
                api_key: api_key.into(),
                project_id: project_id.into(),
            }
            .checked()
        };
        let key = format!("AIza{}", "a".repeat(35));
        assert!(check(&key, "my-project-1").is_ok());
        for (k, p) in [
            ("AIza-short", "my-project"),
            (key.as_str(), "No"),
            (key.as_str(), "a/../b"),
            (key.as_str(), "ends-with-"),
        ] {
            assert!(check(k, p).is_err());
        }
    }

    #[test]
    fn a_stored_project_with_unknown_fields_is_refused() {
        let json = r#"{"provider":"supabase","url":"u","key":"k","secret":"s"}"#;
        assert!(serde_json::from_str::<Project>(json).is_err());
    }

    #[derive(Default)]
    struct Kept {
        refresh: Mutex<String>,
        access: Mutex<Option<(Zeroizing<String>, Instant)>>,
        fail_save: bool,
    }

    impl Vault for Kept {
        fn access(&self) -> Option<(Zeroizing<String>, Instant)> {
            self.access.lock().unwrap().clone()
        }
        fn set_access(&self, access: Option<(Zeroizing<String>, Instant)>) {
            *self.access.lock().unwrap() = access;
        }
        fn refresh_token(&self) -> Result<Zeroizing<String>, CloudError> {
            Ok(Zeroizing::new(self.refresh.lock().unwrap().clone()))
        }
        fn save_refresh_token(&self, token: &str) -> Result<(), CloudError> {
            if self.fail_save {
                return Err(CloudError::Protocol("disk full".into()));
            }
            *self.refresh.lock().unwrap() = token.into();
            Ok(())
        }
    }

    fn rotating(old: &str, _: &Cancel) -> Result<Grant, CloudError> {
        let next = format!("{old}+");
        Grant::new(Some("access"), Some(&next), 3600, Some("me"), None)
    }

    #[test]
    fn a_rotated_refresh_token_is_saved_before_the_access_token_is_used() {
        let kept = Arc::new(Kept::default());
        *kept.refresh.lock().unwrap() = "r".into();
        let tokens = ProjectTokens::new(kept.clone(), "me", rotating);
        let cancel = Cancel::default();
        assert_eq!(tokens.token(&cancel).unwrap(), "access");
        assert_eq!(*kept.refresh.lock().unwrap(), "r+");
        // Cached: no second refresh.
        tokens.token(&cancel).unwrap();
        assert_eq!(*kept.refresh.lock().unwrap(), "r+");
        tokens.rejected("access");
        tokens.token(&cancel).unwrap();
        assert_eq!(*kept.refresh.lock().unwrap(), "r++");
    }

    #[test]
    fn a_token_that_cannot_be_saved_is_not_used() {
        let kept = Arc::new(Kept {
            fail_save: true,
            ..Kept::default()
        });
        let tokens = ProjectTokens::new(kept.clone(), "me", rotating);
        assert!(tokens.token(&Cancel::default()).is_err());
        assert!(kept.access().is_none());
    }

    #[test]
    fn a_refresh_for_another_person_is_refused() {
        let tokens = ProjectTokens::new(Kept::default(), "someone-else", rotating);
        assert_eq!(
            tokens.token(&Cancel::default()),
            Err(CloudError::Unauthorized)
        );
    }
}
