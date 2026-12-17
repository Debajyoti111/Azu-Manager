/// Google OAuth client ids are build-time configuration and never committed: they come from
/// the environment, or from `google-oauth.env` next to this file (git-ignored). Without them
/// the app builds and shows no Drive sync.
const OAUTH_KEYS: &[&str] = &[
    "AZU_GOOGLE_DESKTOP_CLIENT_ID",
    "AZU_GOOGLE_DESKTOP_CLIENT_SECRET",
    "AZU_GOOGLE_ANDROID_CLIENT_ID",
];

fn main() {
    println!("cargo:rerun-if-changed=google-oauth.env");
    let file = std::fs::read_to_string("google-oauth.env").unwrap_or_default();
    for key in OAUTH_KEYS {
        println!("cargo:rerun-if-env-changed={key}");
        if std::env::var_os(key).is_some() {
            continue;
        }
        let value = file
            .lines()
            .filter_map(|l| l.split_once('='))
            .find(|(k, _)| k.trim() == *key)
            .map(|(_, v)| v.trim());
        if let Some(v) = value.filter(|v| !v.is_empty()) {
            println!("cargo:rustc-env={key}={v}");
        }
    }
    tauri_build::build()
}
