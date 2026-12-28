use super::*;

const P: &str = "0123456789abcdef0123456789abcdef";

struct Plain;

impl crate::sync::Seal for Plain {
    fn seal(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        Ok(b.to_vec())
    }
    fn open(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        Ok(b.to_vec())
    }
}

fn files(dir: &std::path::Path) -> Files<'static, Plain> {
    Files {
        dir: dir.to_owned(),
        profile_id: P.into(),
        seal: &Plain,
    }
}

fn supabase() -> Project {
    Project::Supabase {
        url: "https://abcdefghijklmnopqrst.supabase.co".into(),
        key: "sb_publishable_0123456789abcdef".into(),
    }
}

fn remote(project: Option<Project>, user: &str) -> Remote {
    Remote {
        project,
        label: format!("{user}@example.test"),
        user_id: user.into(),
        refresh_token: None,
        session: None,
        key: None,
    }
}

fn saved_key() -> SavedKey {
    SavedKey {
        profile_id: P.into(),
        key_id: P.into(),
        key: "00".repeat(32).into(),
        device_id: P.into(),
        user_id: "me".into(),
        label: "me@example.test".into(),
        slots: Slots::default(),
    }
}

#[test]
fn another_storage_is_only_a_candidate_while_one_is_in_use() {
    let tmp = tempfile::tempdir().unwrap();
    let f = files(tmp.path());
    assert!(adopt_sign_in(&f, remote(None, "me")).unwrap().is_none());
    // Signed in but not connected yet: a different storage simply takes its place.
    assert!(
        adopt_sign_in(&f, remote(Some(supabase()), "me"))
            .unwrap()
            .is_none()
    );
    f.save_key(&saved_key()).unwrap();
    let candidate = adopt_sign_in(&f, remote(None, "me")).unwrap();
    assert!(candidate.is_some());
    assert_eq!(f.remote().unwrap().unwrap().name(), "Supabase");
    assert_eq!(status_of(&f, true).unwrap().provider, "supabase");
    // The same storage again renews the sign-in and keeps the key.
    assert!(
        adopt_sign_in(&f, remote(Some(supabase()), "me"))
            .unwrap()
            .is_none()
    );
    assert_eq!(status_of(&f, true).unwrap().state, "ready");
    let e = adopt_sign_in(&f, remote(Some(supabase()), "someone"))
        .err()
        .unwrap();
    assert_eq!(e.code, "wrong_account");
}

#[test]
fn only_google_drive_data_can_be_deleted_from_the_app() {
    assert!(require_drive(&remote(None, "me")).is_ok());
    let e = require_drive(&remote(Some(supabase()), "me")).unwrap_err();
    assert_eq!(e.code, "unsupported");
}

#[test]
fn a_linked_device_finishes_at_the_storage_the_link_names() {
    let tmp = tempfile::tempdir().unwrap();
    let f = files(tmp.path());
    let link = record::Link::of(&saved_key(), Some(&supabase()));
    f.accept(&serde_json::to_vec(&Some(link)).unwrap()).unwrap();
    let s = status_of(&f, false).unwrap();
    assert_eq!((s.state, s.provider), ("signinNeeded", "supabase"));
    let e = adopt_sign_in(&f, remote(None, "me")).err().unwrap();
    assert!(e.message.contains("Supabase"), "{}", e.message);
    assert!(adopt_sign_in(&f, remote(Some(supabase()), "other")).is_err());
    assert!(
        adopt_sign_in(&f, remote(Some(supabase()), "me"))
            .unwrap()
            .is_none()
    );
    let s = status_of(&f, false).unwrap();
    assert_eq!((s.state, s.joined), ("connected", true));
}

#[test]
fn an_add_device_code_unlocks_the_key_as_typed_by_a_person() {
    let (id, key) = (crypto::new_id().unwrap(), crypto::new_key().unwrap());
    let code = keys::random_characters::<{ keys::CODE_LEN }>().unwrap();
    let body = new_invite(P, &id, &key, &code, 5_000).unwrap();
    let typed = format!(
        " {}-{} {}",
        code[..4].to_lowercase(),
        &code[4..10],
        code[10..].replace('0', "o")
    );
    let Ok(Typed::Code(typed)) = keys::classify(&typed) else {
        panic!("not read as a code");
    };
    let (found, unlocked) = open_invite(P, &body, 5_000, &typed).unwrap();
    assert_eq!((found, *unlocked), (id, *key));
    assert!(open_invite(P, &body, 9_999_999, &code).is_none());
    assert!(open_invite(&"f".repeat(32), &body, 5_000, &code).is_none());
    assert!(open_invite(P, &body, 5_000, "0000000000000000").is_none());
}

#[test]
fn only_the_linked_google_account_is_accepted() {
    let link = ("123".to_owned(), "me@example.test".to_owned());
    let who = |id: &str| Account {
        id: id.into(),
        email: "whoever@example.test".into(),
    };
    assert!(check_account(Some(&link), &who("123")).is_ok());
    assert!(check_account(None, &who("999")).is_ok());
    let e = check_account(Some(&link), &who("999")).unwrap_err();
    assert_eq!(e.code, "wrong_account");
    assert!(e.message.contains("me@example.test"));
}

#[test]
fn errors_name_the_storage_in_use() {
    let e = CloudCmdError::from(CloudError::Unauthorized).worded("Firebase");
    assert_eq!(e.message, "Sign in to Firebase again to keep syncing.");
}

/// The UI stays silent for `cancelled`, so a sign-in Google ended must never arrive as that.
#[test]
fn a_refused_google_sign_in_says_why() {
    let e = CloudCmdError::from(play_error("refused", "code 10, com.example, SHA-1 AA:BB"));
    assert_eq!(e.code, "setup");
    assert!(e.message.contains("code 10, com.example, SHA-1 AA:BB"));
    assert_ne!(
        CloudCmdError::from(play_error("closed", "")).code,
        "cancelled"
    );
}

/// A new profile has nothing linked, and the webview must not see an account field at all:
/// an empty one once read as "signed in".
#[test]
fn an_unlinked_profile_reports_no_account() {
    let tmp = tempfile::tempdir().unwrap();
    let f = files(tmp.path());
    let status = serde_json::to_value(status_of(&f, true).unwrap()).unwrap();
    assert_eq!(status["state"], "disconnected");
    assert!(status.get("account").is_none());
    assert!(status.get("deviceId").is_none());

    f.save_remote(&remote(None, "me")).unwrap();
    let status = serde_json::to_value(status_of(&f, true).unwrap()).unwrap();
    assert_eq!(status["state"], "connected");
    assert_eq!(status["account"], "me@example.test");
}
