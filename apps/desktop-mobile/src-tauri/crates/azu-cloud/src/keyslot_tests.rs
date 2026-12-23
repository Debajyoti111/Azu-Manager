use super::*;
use crate::Cancel;
use crate::cloud_sync::Retry;
use crate::memory::MemoryStore;

const P: &str = "0123456789abcdef0123456789abcdef";
const PHONE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PC: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const KEY: &str = "cccccccccccccccccccccccccccccccc";

fn with<T>(store: &MemoryStore, f: impl FnOnce(&Session<'_, MemoryStore>) -> T) -> T {
    let retry = Retry {
        sleep: |_| {},
        max_retries: 0,
        ..Retry::default()
    };
    f(&Session {
        store,
        profile_id: P,
        cancel: &Cancel::default(),
        retry: &retry,
    })
}

/// A slot whose "wrapped key" is the secret itself, so a test can say which secret opens it.
fn slot(secret: &str, at: u64) -> Vec<u8> {
    serde_json::to_vec(&SlotBody::sync_key(KEY, secret, at)).unwrap()
}

fn legacy(secret: &str) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({ "v": 1, "keyId": KEY, "slot": secret })).unwrap()
}

/// Every secret that opens something in the store.
fn opens(store: &MemoryStore) -> Vec<String> {
    let survey = with(store, Survey::read).unwrap();
    survey
        .in_force()
        .map(|(_, b)| b)
        .into_iter()
        .chain(survey.legacy())
        .map(|b| head(b).unwrap().slot.as_str().unwrap().to_owned())
        .collect()
}

/// A store from before sync keys: two devices, two different recovery keys.
fn old_store() -> MemoryStore {
    let store = MemoryStore::default();
    with(&store, |s| s.put_key_slot(PHONE, &legacy("phone-recovery"))).unwrap();
    with(&store, |s| s.put_key_slot(PC, &legacy("pc-recovery"))).unwrap();
    store
}

fn run(store: &MemoryStore, body: &[u8], base: Option<u64>) -> Result<Publish, CloudError> {
    with(store, |s| publish(s, KEY, body, base))
}

#[test]
fn the_new_key_replaces_every_older_slot() {
    let store = old_store();
    assert_eq!(run(&store, &slot("new", 1), None), Ok(Publish::Active(1)));
    assert_eq!(opens(&store), ["new"]);
    assert_eq!(
        run(&store, &slot("newer", 2), Some(1)),
        Ok(Publish::Active(2))
    );
    assert_eq!(opens(&store), ["newer"]);
}

#[test]
fn a_failure_at_any_step_keeps_a_working_key_and_a_retry_finishes() {
    // Fail the 1st store call, then the 2nd, and so on until a run needs none of them.
    for fail_at in 0.. {
        let store = old_store();
        run(&store, &slot("one", 1), None).unwrap();
        store.succeed_next(fail_at);
        store.fail_next([CloudError::Offline]);
        let body = slot("two", 2);
        let first = run(&store, &body, Some(1));
        store.heal();
        let open = opens(&store);
        assert!(!open.is_empty(), "step {fail_at}: locked out");
        if let Ok(done) = first {
            assert_eq!((done, open), (Publish::Active(2), vec!["two".to_owned()]));
            assert!(fail_at >= 6, "only {fail_at} steps");
            return;
        }
        // The same call again, as after a restart: the pending slot and base were saved.
        assert_eq!(
            run(&store, &body, Some(1)),
            Ok(Publish::Active(2)),
            "step {fail_at}"
        );
        assert_eq!(opens(&store), ["two"], "step {fail_at}");
    }
}

#[test]
fn a_lost_answer_to_the_upload_is_not_read_as_losing() {
    let store = old_store();
    store.lose_next_ack(CloudError::Timeout);
    let body = slot("new", 1);
    assert_eq!(run(&store, &body, None), Err(CloudError::Timeout));
    assert_eq!(run(&store, &body, None), Ok(Publish::Active(1)));
    assert_eq!(opens(&store), ["new"]);
}

#[test]
fn offline_keeps_the_old_keys_until_back_online() {
    let store = old_store();
    store.fail_next([CloudError::Offline]);
    let body = slot("new", 1);
    assert_eq!(run(&store, &body, None), Err(CloudError::Offline));
    assert_eq!(opens(&store).len(), 2);
    assert_eq!(run(&store, &body, None), Ok(Publish::Active(1)));
}

#[test]
fn two_devices_changing_at_once_have_one_winner() {
    let store = old_store();
    assert_eq!(run(&store, &slot("phone", 1), None), Ok(Publish::Active(1)));
    assert_eq!(run(&store, &slot("pc", 2), None), Ok(Publish::Lost));
    assert_eq!(opens(&store), ["phone"]);
    // Also when the winner has not yet removed anything: the seq is taken.
    let store = old_store();
    with(&store, |s| s.put_slot(SLOT_DEVICE, 1, &slot("phone", 1))).unwrap();
    assert_eq!(run(&store, &slot("pc", 2), None), Ok(Publish::Lost));
    assert!(opens(&store).contains(&"phone".to_owned()));
}

#[test]
fn a_replaced_copy_drops_the_change() {
    let store = MemoryStore::default();
    assert_eq!(run(&store, &slot("new", 1), None), Ok(Publish::Replaced));
    assert!(store.is_empty());
}

#[test]
fn installing_overrides_a_stale_slot_in_a_store_moved_back_to() {
    let store = old_store();
    run(&store, &slot("stale", 1), None).unwrap();
    assert!(with(&store, |s| install(s, &slot("current", 2))).unwrap());
    assert_eq!(opens(&store), ["current"]);
    assert_eq!(
        made_at(with(&store, Survey::read).unwrap().in_force().unwrap().1),
        2
    );
}

#[test]
fn an_older_build_still_finds_its_key_after_the_change() {
    let store = old_store();
    run(&store, &slot("new", 1), None).unwrap();
    // What builds without sync keys check before every exchange: any slot with `v` 1 and
    // their key id.
    let found = with(&store, |s| s.key_slots())
        .unwrap()
        .iter()
        .any(|x| head(&x.body).is_some_and(|h| h.key_id == KEY));
    assert!(found);
}

#[test]
fn a_moved_notice_is_not_a_key_slot() {
    let store = MemoryStore::default();
    with(&store, |s| s.put_slot(MOVED_DEVICE, 9, b"notice")).unwrap();
    let survey = with(&store, Survey::read).unwrap();
    assert!(survey.is_empty());
    assert!(!survey.holds(KEY));
    assert_eq!(survey.moved(), Some((9, &b"notice"[..])));
}

#[test]
fn a_store_that_refuses_reads_changes_nothing() {
    let store = old_store();
    store.fail_next([CloudError::Unauthorized]);
    assert_eq!(
        run(&store, &slot("new", 1), None),
        Err(CloudError::Unauthorized)
    );
    assert_eq!(opens(&store).len(), 2);
}
