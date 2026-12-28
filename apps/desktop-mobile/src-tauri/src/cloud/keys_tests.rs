use azu_cloud::Cancel;
use azu_cloud::cloud_sync::Retry;
use azu_cloud::memory::MemoryStore;

use super::*;

const P: &str = "0123456789abcdef0123456789abcdef";
const PC: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const RECOVERY: &str = "ABCDE12345ABCDE12345ABCDE";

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

struct Device {
    key_id: String,
    key: Key,
    slots: Slots,
}

impl Device {
    /// What `cloud_activate` does, and the first check after it.
    fn connect(
        store: &MemoryStore,
        key_id: String,
        key: Key,
        carried: Option<Carried>,
        sync_key: Option<&str>,
    ) -> Device {
        let remote_exists = !with(store, Survey::read).unwrap().is_empty();
        let (key_id, key) = with(store, |s| {
            set_up_copy(
                s,
                Plan {
                    username: "alex",
                    key_id,
                    key,
                    carried,
                    sync_key,
                    remote_exists,
                    replace: false,
                    now: 1,
                    keep_moved: false,
                },
            )
        })
        .unwrap();
        let mut d = Device {
            key_id,
            key,
            slots: Slots::default(),
        };
        d.check(store).unwrap();
        d
    }

    fn first(store: &MemoryStore, sync_key: &str) -> Device {
        Device::connect(
            store,
            crypto::new_id().unwrap(),
            crypto::new_key().unwrap(),
            None,
            Some(sync_key),
        )
    }

    fn twin(&self) -> Device {
        Device {
            key_id: self.key_id.clone(),
            key: self.key.clone(),
            slots: self.slots.clone(),
        }
    }

    fn check(&mut self, store: &MemoryStore) -> Result<(), CloudCmdError> {
        with(store, |s| {
            check_copy(s, &self.key_id, &self.key, &mut self.slots, false)
        })
    }

    /// Makes and confirms a new sync key.
    fn change(&mut self, sync_key: &str, at: u64) {
        let body = sync_slot(P, &self.key_id, &self.key, sync_key, at).unwrap();
        self.slots.pending = Some(PendingSlot {
            body: String::from_utf8(body).unwrap(),
            base: self.slots.slot.as_ref().map(|_| self.slots.slot_seq),
        });
    }
}

fn key() -> String {
    new_sync_key().unwrap().1.to_string()
}

fn opens(store: &MemoryStore, typed: &Typed) -> Option<Key> {
    with(store, |s| {
        let survey = Survey::read(s).unwrap();
        open_copy(P, &survey, typed).ok().flatten().map(|x| x.1)
    })
}

fn opens_with(store: &MemoryStore, sync_key: &str) -> Option<Key> {
    opens(store, &Typed::SyncKey(Zeroizing::new(sync_key.into())))
}

#[test]
fn the_three_secrets_cannot_be_mistaken_for_each_other() {
    let (shown, used) = new_sync_key().unwrap();
    assert!(shown.starts_with("SU-") && shown.len() == 3 + 25 + 4);
    let typed = shown.to_lowercase().replace('-', " ").replace('0', "o");
    assert!(matches!(classify(&typed), Ok(Typed::SyncKey(k)) if *k == *used));
    assert!(matches!(
        classify("abcd-efgh-jkmn-pqrs"),
        Ok(Typed::Code(_))
    ));
    assert!(matches!(classify(RECOVERY), Ok(Typed::Recovery(_))));
    for bad in ["", "SU-ABC", "hello", &shown[..20]] {
        assert!(classify(bad).is_err(), "{bad}");
    }
}

#[test]
fn changing_the_sync_key_refuses_the_old_one_and_leaves_other_devices_alone() {
    let store = MemoryStore::default();
    let old = key();
    let mut phone = Device::first(&store, &old);
    let mut pc = phone.twin();
    with(&store, |s| s.push(&phone.key, PC, 1, b"before")).unwrap();
    let new = key();
    phone.change(&new, 2);
    phone.check(&store).unwrap();
    assert_eq!(phone.slots.state(), "active");
    assert!(opens_with(&store, &old).is_none());
    assert_eq!(*opens_with(&store, &new).unwrap(), *phone.key);
    // The other device does nothing: same data key, old batches still readable.
    pc.check(&store).unwrap();
    assert_eq!(pc.slots.notice.as_deref(), Some("changed"));
    let pulled = with(&store, |s| s.pull(&pc.key, None, &Default::default())).unwrap();
    assert_eq!(pulled.batches.len(), 1);
    assert!(pulled.problems.is_empty());
}

#[test]
fn an_offline_change_waits_and_the_old_key_keeps_working() {
    let store = MemoryStore::default();
    let old = key();
    let mut phone = Device::first(&store, &old);
    let new = key();
    phone.change(&new, 2);
    store.fail_next([CloudError::Offline]);
    assert!(phone.check(&store).is_err());
    assert_eq!(phone.slots.state(), "pending");
    assert!(opens_with(&store, &old).is_some());
    // Restarted: the pending slot comes back from disk, then the network does.
    let saved = serde_json::to_string(&phone.slots).unwrap();
    assert!(!saved.contains(new.as_str()), "the key itself is not kept");
    phone.slots = serde_json::from_str(&saved).unwrap();
    phone.check(&store).unwrap();
    assert!(opens_with(&store, &new).is_some());
    assert!(opens_with(&store, &old).is_none());
}

#[test]
fn a_failure_at_every_step_of_a_change_never_locks_the_person_out() {
    for fail_at in 0..24 {
        let store = MemoryStore::default();
        let old = key();
        let mut phone = Device::first(&store, &old);
        let new = key();
        phone.change(&new, 2);
        store.succeed_next(fail_at);
        store.fail_next([CloudError::Timeout]);
        let _ = phone.check(&store);
        store.heal();
        assert!(
            opens_with(&store, &old).is_some() || opens_with(&store, &new).is_some(),
            "step {fail_at}"
        );
        phone.check(&store).unwrap();
        assert!(opens_with(&store, &new).is_some(), "step {fail_at}");
        assert!(opens_with(&store, &old).is_none(), "step {fail_at}");
    }
}

#[test]
fn the_device_that_changed_the_key_second_is_told() {
    let store = MemoryStore::default();
    let mut phone = Device::first(&store, &key());
    let mut pc = phone.twin();
    let (a, b) = (key(), key());
    phone.change(&a, 2);
    pc.change(&b, 3);
    phone.check(&store).unwrap();
    pc.check(&store).unwrap();
    assert_eq!(pc.slots.notice.as_deref(), Some("lost"));
    assert_eq!(pc.slots.state(), "active");
    assert!(opens_with(&store, &a).is_some());
    assert!(opens_with(&store, &b).is_none());
}

/// A store from before sync keys, and a linked device.
fn old_copy() -> (MemoryStore, Device) {
    let store = MemoryStore::default();
    let (key_id, key) = (crypto::new_id().unwrap(), crypto::new_key().unwrap());
    let wrapped = vault::wrap(&key, &context(P, &key_id, false), RECOVERY).unwrap();
    let body = serde_json::json!({ "v": 1, "keyId": key_id, "slot": wrapped }).to_string();
    with(&store, |s| s.put_key_slot(PC, body.as_bytes())).unwrap();
    let mut d = Device {
        key_id,
        key,
        slots: Slots::default(),
    };
    d.check(&store).unwrap();
    (store, d)
}

#[test]
fn an_old_copy_opens_with_the_recovery_key_until_it_has_a_sync_key() {
    let recovery = || Typed::Recovery(Zeroizing::new(RECOVERY.into()));
    let (store, mut d) = old_copy();
    assert_eq!(d.slots.state(), "none");
    assert!(opens(&store, &recovery()).is_some());
    // Sync goes on while the person has not made a key.
    d.check(&store).unwrap();
    let new = key();
    d.change(&new, 2);
    store.fail_next([CloudError::Offline]);
    assert!(d.check(&store).is_err());
    assert!(opens(&store, &recovery()).is_some(), "not yet uploaded");
    d.check(&store).unwrap();
    assert!(opens_with(&store, &new).is_some());
    assert!(opens(&store, &recovery()).is_none());
    let e = with(&store, |s| {
        open_copy(P, &Survey::read(s).unwrap(), &recovery())
    })
    .err();
    assert!(e.unwrap().message.contains("sync key now"));
}

#[test]
fn the_current_key_opens_the_store_after_every_move() {
    let new = key();
    let first_store = MemoryStore::default();
    let mut device = Device::first(&first_store, &key());
    device.change(&new, 2);
    device.check(&first_store).unwrap();
    // Three stores stand for the three providers; every ordered pair is one move.
    let stores = [first_store, MemoryStore::default(), MemoryStore::default()];
    for to in [1, 2, 0, 2, 1, 0] {
        let store = &stores[to];
        device = Device::connect(
            store,
            device.key_id.clone(),
            device.key.clone(),
            device.slots.carried(),
            None,
        );
        assert_eq!(*opens_with(store, &new).unwrap(), *device.key, "to {to}");
    }
}

#[test]
fn moving_back_replaces_a_stale_key_and_a_move_carries_a_pending_one() {
    let (a, b) = (key(), key());
    let (left, right) = (MemoryStore::default(), MemoryStore::default());
    let mut d = Device::first(&left, &a);
    d = Device::connect(
        &right,
        d.key_id.clone(),
        d.key.clone(),
        d.slots.carried(),
        None,
    );
    d.change(&b, 9);
    // Never uploaded to the old store: the move takes it along.
    let back = Device::connect(
        &left,
        d.key_id.clone(),
        d.key.clone(),
        d.slots.carried(),
        None,
    );
    assert_eq!(back.slots.state(), "active");
    assert!(opens_with(&left, &b).is_some());
    assert!(opens_with(&left, &a).is_none());
}

#[test]
fn an_unmigrated_copy_moves_with_its_recovery_slots() {
    let (_, d) = old_copy();
    let new_store = MemoryStore::default();
    let moved = Device::connect(
        &new_store,
        d.key_id.clone(),
        d.key.clone(),
        d.slots.carried(),
        None,
    );
    assert_eq!(moved.slots.state(), "none");
    let recovery = Typed::Recovery(Zeroizing::new(RECOVERY.into()));
    assert!(opens(&new_store, &recovery).is_some());
}

#[test]
fn the_other_devices_learn_where_the_profile_went() {
    let store = MemoryStore::default();
    let mut d = Device::first(&store, &key());
    let to = Project::Firebase {
        api_key: format!("AIza{}", "a".repeat(35)),
        project_id: "my-project".into(),
    };
    with(&store, |s| leave_moved_notice(s, &d.key, Some(&to), 50)).unwrap();
    let e = d.check(&store).unwrap_err();
    assert_eq!(e.code, "moved");
    assert!(e.message.contains("Firebase"));
    // A move reading the old store is not stopped by it.
    with(&store, |s| {
        check_copy(s, &d.key_id, &d.key, &mut d.slots, true)
    })
    .unwrap();
    // Someone without the data key cannot make devices move.
    let other = crypto::new_key().unwrap();
    with(&store, |s| leave_moved_notice(s, &other, None, 60)).unwrap();
    d.check(&store).unwrap();
}

#[test]
fn replacing_makes_a_new_data_key_under_the_typed_sync_key() {
    let store = MemoryStore::default();
    let (old, new) = (key(), key());
    let mut other = Device::first(&store, &old);
    with(&store, |s| s.push(&other.key, PC, 1, b"theirs")).unwrap();
    let (_, data) = with(&store, |s| {
        set_up_copy(
            s,
            Plan {
                username: "alex",
                key_id: other.key_id.clone(),
                key: other.key.clone(),
                carried: None,
                sync_key: Some(&new),
                remote_exists: true,
                replace: true,
                now: 3,
                keep_moved: false,
            },
        )
    })
    .unwrap();
    assert_ne!(*data, *other.key);
    assert!(opens_with(&store, &old).is_none());
    assert_eq!(*opens_with(&store, &new).unwrap(), *data);
    assert_eq!(other.check(&store).unwrap_err().code, "replaced");
}

#[test]
fn a_device_whose_online_copy_was_deleted_stops_before_it_uploads() {
    let store = MemoryStore::default();
    let mut other = Device::first(&store, &key());
    // A batch that was on its way when the copy was deleted does not bring it back.
    with(&store, |s| s.wipe()).unwrap();
    with(&store, |s| s.push(&other.key, PC, 1, b"late")).unwrap();
    let e = other.check(&store).unwrap_err();
    assert_eq!(e.code, "replaced");
    assert!(e.message.contains("was deleted"), "{}", e.message);
    assert_eq!(store.len(), 1);
}

/// What `cloud_replace_exposed` does: decide, keep it on this device, then carry it out.
fn start_rotation(store: &MemoryStore, d: &mut Device, sync_key: &str) {
    let (key_id, key, rotation) =
        with(store, |s| plan_rotation(s, &d.key_id, sync_key, 3)).unwrap();
    (d.key_id, d.key) = (key_id, key);
    d.slots = Slots {
        rotate: Some(rotation),
        ..Slots::default()
    };
}

fn left_behind(store: &MemoryStore, key: &Key) -> usize {
    let pulled = with(store, |s| s.pull(key, None, &Default::default())).unwrap();
    pulled.batches.len() + pulled.problems.len()
}

#[test]
fn an_exposed_key_is_retired_with_the_data_key_it_wrapped() {
    let (old, new) = (key(), key());
    for failing_call in 0..40 {
        let store = MemoryStore::default();
        let mut d = Device::first(&store, &old);
        let mut other = d.twin();
        with(&store, |s| s.push(&d.key, PC, 1, b"theirs")).unwrap();
        start_rotation(&store, &mut d, &new);
        store.succeed_next(failing_call);
        store.fail_next([CloudError::Offline]);
        let first = d.check(&store);
        store.heal();
        if first.is_err() {
            // Whatever failed, one of the keys still opens the copy and the next check finishes.
            assert!(opens_with(&store, &old).is_some() || opens_with(&store, &new).is_some());
            d.check(&store).unwrap();
        }
        assert!(opens_with(&store, &old).is_none(), "call {failing_call}");
        assert_eq!(*opens_with(&store, &new).unwrap(), *d.key);
        assert_eq!(left_behind(&store, &d.key), 0, "call {failing_call}");
        assert!(d.slots.rotate.is_none());
        assert_eq!(other.check(&store).unwrap_err().code, "replaced");
    }
}

#[test]
fn leftovers_of_a_copy_that_lost_its_keys_do_not_block_the_next_one() {
    let store = MemoryStore::default();
    let gone = crypto::new_key().unwrap();
    with(&store, |s| s.push(&gone, PC, 1, b"unreadable now")).unwrap();
    let d = Device::first(&store, &key());
    assert_eq!(left_behind(&store, &d.key), 0);
}

#[test]
fn a_change_that_lost_or_was_replaced_is_never_reported_active() {
    let store = MemoryStore::default();
    let mut a = Device::first(&store, &key());
    let mut b = a.twin();
    a.change(&key(), 5);
    let mine = a.slots.pending.clone().unwrap().body;
    b.change(&key(), 6);
    b.check(&store).unwrap();
    a.check(&store).unwrap();
    assert_eq!(outcome(&a.slots, &mine), "lost");
    let theirs = b.slots.slot.clone().unwrap();
    assert_eq!(outcome(&b.slots, &theirs), "active");
}

#[test]
fn connecting_again_to_the_store_that_was_left_is_refused() {
    let store = MemoryStore::default();
    let d = Device::first(&store, &key());
    let to = Project::Firebase {
        api_key: format!("AIza{}", "a".repeat(35)),
        project_id: "my-project".into(),
    };
    with(&store, |s| leave_moved_notice(s, &d.key, Some(&to), 50)).unwrap();
    let survey = with(&store, Survey::read).unwrap();
    let e = refuse_if_moved(P, &survey, &d.key, None).unwrap_err();
    assert_eq!(e.code, "moved");
    // A notice that names the very store being connected means nothing.
    refuse_if_moved(P, &survey, &d.key, Some(&to)).unwrap();
}

#[test]
fn a_slot_copied_to_another_profile_does_not_open() {
    let (id, key) = (crypto::new_id().unwrap(), crypto::new_key().unwrap());
    let body = sync_slot(P, &id, &key, RECOVERY, 1).unwrap();
    assert!(open_slot(P, &body, RECOVERY).is_some());
    assert!(open_slot(&"f".repeat(32), &body, RECOVERY).is_none());
}

#[test]
fn a_store_that_was_left_is_taken_back_only_once_the_connect_is_saved() {
    let store = MemoryStore::default();
    let sync = key();
    let phone = Device::first(&store, &sync);
    let to = Project::Supabase {
        url: "https://abcdefghijklmnopqrst.supabase.co".into(),
        key: "sb_publishable_abc".into(),
    };
    with(&store, |s| leave_moved_notice(s, &phone.key, Some(&to), 50)).unwrap();
    let noticed = || with(&store, Survey::read).unwrap().moved().is_some();

    for replace in [false, true] {
        let plan = Plan {
            username: "alex",
            key_id: phone.key_id.clone(),
            key: phone.key.clone(),
            carried: None,
            sync_key: Some(&sync),
            remote_exists: true,
            replace,
            now: 60,
            keep_moved: true,
        };
        let (key_id, data) = with(&store, |s| set_up_copy(s, plan)).unwrap();
        assert!(noticed(), "not yet saved, replace {replace}");
        if replace {
            // Saved: the next check removes the notice, also after a failure.
            let mut slots = Slots {
                take_over: true,
                ..Slots::default()
            };
            store.fail_next([CloudError::Offline]);
            assert!(with(&store, |s| check_copy(s, &key_id, &data, &mut slots, false)).is_err());
            assert!(slots.take_over);
            with(&store, |s| check_copy(s, &key_id, &data, &mut slots, false)).unwrap();
            assert!(!slots.take_over && !noticed());
        }
    }
}
