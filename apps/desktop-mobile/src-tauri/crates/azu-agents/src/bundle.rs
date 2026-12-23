//! The one-click extension for Claude Desktop (.mcpb, a zip with a manifest). It holds no
//! secret: Desktop asks for the token when it is installed and keeps it as a sensitive value.
//! Its only code starts the installed app with `mcp` and passes standard input and output
//! through, so the extension never goes stale when the app updates.

use std::io::Write;

use serde_json::{Value, json};
use zip::write::SimpleFileOptions;

use crate::tools;

// Desktop runs this on its own Node runtime, where only piped streams work.
const LAUNCHER: &str = r#"'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');

const app = process.env.QUESTLINE_APP || '';
if (!path.isAbsolute(app) || path.extname(app).toLowerCase() !== '.exe') {
  process.stderr.write('Choose the Questline app file (azu-manager.exe) in the extension settings.\n');
  process.exit(1);
}
const child = spawn(app, ['mcp'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
child.on('error', (e) => {
  process.stderr.write(`Questline could not be started: ${e.message}\n`);
  process.exit(1);
});
child.stdin.on('error', () => {});
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
child.on('close', (code) => process.exit(code ?? 1));
"#;

/// The path with the user's folder written as `${HOME}`, which Claude Desktop expands, so a
/// shared file does not carry their Windows user name.
pub fn portable_path(app_path: &str, home: Option<&str>) -> String {
    let home = home
        .map(|h| h.trim_end_matches('\\'))
        .filter(|h| !h.is_empty());
    if let Some(home) = home
        && let (Some(start), Some(rest)) = (app_path.get(..home.len()), app_path.get(home.len()..))
        && start.eq_ignore_ascii_case(home)
        && rest.starts_with('\\')
    {
        return format!("${{HOME}}{rest}");
    }
    app_path.to_string()
}

pub fn manifest(app_path: &str, version: &str) -> Value {
    let listed: Vec<Value> = tools::catalog()
        .iter()
        .map(|t| json!({ "name": t.name, "description": t.description }))
        .collect();
    json!({
        "manifest_version": "0.3",
        "name": "questline",
        "display_name": "Questline",
        "version": version,
        "description": "Read and change tasks, habits, projects and notes in the Questline app on this PC.",
        "author": { "name": "Questline" },
        "server": {
            "type": "node",
            "entry_point": "server/index.js",
            "mcp_config": {
                "command": "node",
                "args": ["${__dirname}/server/index.js"],
                "env": {
                    "QUESTLINE_TOKEN": "${user_config.token}",
                    "QUESTLINE_APP": "${user_config.app_path}"
                }
            }
        },
        "tools": listed,
        "user_config": {
            "token": {
                "type": "string",
                "title": "Connection token",
                "description": "From Questline: Settings, Connect AI assistants, Add connection.",
                "sensitive": true,
                "required": true
            },
            "app_path": {
                "type": "file",
                "title": "Questline app file",
                "description": "azu-manager.exe of the installed app. Leave as it is unless you moved the app.",
                "default": app_path,
                "required": true
            }
        },
        "compatibility": { "platforms": ["win32"] }
    })
}

pub fn build(app_path: &str, version: &str) -> Result<Vec<u8>, String> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let manifest =
        serde_json::to_vec_pretty(&manifest(app_path, version)).map_err(|e| e.to_string())?;
    for (name, body) in [
        ("manifest.json", manifest.as_slice()),
        ("server/index.js", LAUNCHER.as_bytes()),
    ] {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(body).map_err(|e| e.to_string())?;
    }
    Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn the_user_folder_is_not_written_into_the_bundle() {
        let exe = r"C:\Users\Ann\AppData\Local\Questline\azu-manager.exe";
        assert_eq!(
            portable_path(exe, Some(r"c:\users\ann")),
            r"${HOME}\AppData\Local\Questline\azu-manager.exe"
        );
        // Another folder that only starts alike, and paths elsewhere, stay as they are.
        assert_eq!(portable_path(exe, Some(r"C:\Users\An")), exe);
        assert_eq!(
            portable_path(r"D:\q.exe", Some(r"C:\Users\Ann")),
            r"D:\q.exe"
        );
        assert_eq!(portable_path(exe, None), exe);
    }

    #[test]
    fn the_bundle_asks_for_the_token_and_carries_none() {
        let bytes = build(r"C:\Apps\azu-manager.exe", "1.2.3").unwrap();
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        assert_eq!(zip.len(), 2);
        let mut text = String::new();
        zip.by_name("manifest.json")
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        assert!(!text.contains("qlt_"));
        let m: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(m["user_config"]["token"]["sensitive"], true);
        assert_eq!(
            m["server"]["mcp_config"]["env"]["QUESTLINE_TOKEN"],
            "${user_config.token}"
        );
        assert_eq!(
            m["user_config"]["app_path"]["default"],
            r"C:\Apps\azu-manager.exe"
        );
        assert!(zip.by_name("server/index.js").is_ok());
    }
}
