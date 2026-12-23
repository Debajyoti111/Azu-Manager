use super::*;

const P: &str = "0123456789abcdef0123456789abcdef";

/// Stands in for DPAPI or the Android Keystore.
struct Plain;

impl Seal for Plain {
    fn seal(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        Ok(b.to_vec())
    }
    fn open(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        Ok(b.to_vec())
    }
}

fn files(dir: &Path) -> Files<'static, Plain> {
    Files {
        dir: dir.to_owned(),
        profile_id: P.into(),
        seal: &Plain,
    }
}

fn saved_key() -> SavedKey {
    SavedKey {
        profile_id: P.into(),
        key_id: P.into(),
        key: "00".repeat(32).into(),
        device_id: P.into(),
        user_id: "123".into(),
        label: "me@example.test".into(),
        slots: Slots::default(),
    }
}

fn project() -> Project {
    Project::Supabase {
        url: "https://abcdefghijklmnopqrst.supabase.co".into(),
        key: "sb_publishable_0123456789abcdef".into(),
    }
}

fn remote(project: Option<Project>, key: Option<SavedKey>) -> Remote {
    Remote {
        session: project.as_ref().map(|_| "session-secret".into()),
        refresh_token: project.is_none().then(|| "google-secret".into()),
        project,
        label: "me@example.test".into(),
        user_id: "123".into(),
        key,
    }
}

/// The files an installed Drive user has today, byte for byte in their old shape.
#[test]
fn files_from_before_projects_read_as_google_drive_without_a_new_sign_in() {
    let tmp = tempfile::tempdir().unwrap();
    std::fs::write(
        tmp.path().join(ACCOUNT_FILE),
        r#"{"label":"me@example.test","userId":"123","refreshToken":"google-secret"}"#,
    )
    .unwrap();
    let old_key = format!(
        r#"{{"profileId":"{P}","keyId":"{P}","key":"{}","deviceId":"{P}","userId":"123","label":"me@example.test"}}"#,
        "00".repeat(32)
    );
    std::fs::write(tmp.path().join(KEY_FILE), old_key).unwrap();
    let f = files(tmp.path());
    let r = f.remote().unwrap().unwrap();
    assert!(r.project.is_none());
    assert_eq!(r.name(), "Google Drive");
    assert_eq!(r.refresh_token.as_deref(), Some("google-secret"));
    let k = f.key(Some(&r)).unwrap().unwrap();
    assert_eq!((k.device_id.as_str(), k.slots.state()), (P, "unknown"));
    // Saving anything about the key keeps the Drive files where an older build looks.
    f.save_key(&k).unwrap();
    assert!(f.remote().unwrap().unwrap().key.is_none());
}

#[test]
fn switching_is_one_step_in_both_directions() {
    let tmp = tempfile::tempdir().unwrap();
    let f = files(tmp.path());
    f.save_remote(&remote(None, None)).unwrap();
    f.save_key(&saved_key()).unwrap();
    let mut next = saved_key();
    next.device_id = "a".repeat(32);
    f.switch_to(&remote(Some(project()), Some(next.clone())))
        .unwrap();
    let r = f.remote().unwrap().unwrap();
    assert_eq!(r.name(), "Supabase");
    assert_eq!(f.key(Some(&r)).unwrap().unwrap().device_id, next.device_id);
    assert!(!tmp.path().join(KEY_FILE).exists());

    // A crash after the rename but before the clean up: the stale file is not read.
    std::fs::write(
        tmp.path().join(KEY_FILE),
        serde_json::to_vec(&saved_key()).unwrap(),
    )
    .unwrap();
    assert_eq!(f.key(Some(&r)).unwrap().unwrap().device_id, next.device_id);
    f.switch_to(&remote(None, Some(next.clone()))).unwrap();
    let r = f.remote().unwrap().unwrap();
    assert_eq!(r.name(), "Google Drive");
    assert_eq!(f.key(Some(&r)).unwrap().unwrap().device_id, next.device_id);
}

#[test]
fn a_link_carries_the_provider_and_public_config_but_no_token() {
    let tmp = tempfile::tempdir().unwrap();
    let f = files(tmp.path());
    f.save_remote(&remote(Some(project()), Some(saved_key())))
        .unwrap();
    let json = serde_json::to_string(&f.link().unwrap()).unwrap();
    assert!(json.contains("supabase"), "{json}");
    assert!(!json.contains("secret") && !json.to_lowercase().contains("token"));

    // The shape builds without projects read: `userId` is required there.
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct OldLink {
        #[allow(dead_code)]
        profile_id: String,
        #[allow(dead_code)]
        user_id: String,
    }
    assert!(serde_json::from_str::<Option<OldLink>>(&json).is_err());
    let drive = serde_json::to_string(&Link::of(&saved_key(), None)).unwrap();
    assert!(serde_json::from_str::<Option<OldLink>>(&drive).is_ok());
}

#[test]
fn a_link_says_where_it_points_before_it_is_kept() {
    let frame = serde_json::to_vec(&Some(Link::of(&saved_key(), Some(&project())))).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let f = files(tmp.path());
    let offer = f.offer(&frame).unwrap().unwrap();
    assert_eq!(offer.provider, "Supabase");
    assert!(offer.project.unwrap().ends_with(".supabase.co"));
    assert_eq!(offer.account, saved_key().label);
    assert!(f.join().unwrap().is_none());
    assert_eq!(f.offer(b"null").unwrap(), None);
    f.save_key(&saved_key()).unwrap();
    assert!(f.offer(&frame).is_err());
}

#[test]
fn a_link_is_accepted_once_and_never_over_what_is_there() {
    let frame = serde_json::to_vec(&Some(Link::of(&saved_key(), Some(&project())))).unwrap();
    let other = serde_json::to_vec(&Some(Link::of(&saved_key(), None))).unwrap();

    let tmp = tempfile::tempdir().unwrap();
    let f = files(tmp.path());
    f.accept(b"null").unwrap();
    assert!(f.join().unwrap().is_none());
    f.accept(&frame).unwrap();
    f.accept(&frame).unwrap();
    assert!(f.accept(&other).is_err());
    assert!(f.join().unwrap().unwrap().project == Some(project()));

    let tmp = tempfile::tempdir().unwrap();
    let f = files(tmp.path());
    f.save_key(&saved_key()).unwrap();
    assert!(f.accept(&frame).is_err());
    assert!(f.join().unwrap().is_none());

    let tmp = tempfile::tempdir().unwrap();
    let mut foreign = saved_key();
    foreign.profile_id = "f".repeat(32);
    let foreign = serde_json::to_vec(&Some(Link::of(&foreign, None))).unwrap();
    assert!(files(tmp.path()).accept(&foreign).is_err());
}
