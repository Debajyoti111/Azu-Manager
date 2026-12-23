use std::net::Ipv4Addr;
use std::thread;

use azu_sync::{DeviceKey, Hello, Invite, LinkRole, Listener, SyncError, connect, link_role};

fn hello(name: &str) -> Hello {
    Hello::new(
        "0123456789abcdef0123456789abcdef".into(),
        name.into(),
        "Test PC".into(),
    )
}

fn listen() -> (Listener, Invite, DeviceKey) {
    let key = DeviceKey::generate();
    let (l, inv) = Listener::bind(Ipv4Addr::LOCALHOST, key.clone()).unwrap();
    (l, inv, key)
}

#[test]
fn handshake_exchanges_hellos_and_large_frames() {
    let (l, inv, server_key) = listen();
    let client_key = DeviceKey::generate();
    let client_pub = client_key.public();
    let server = thread::spawn(move || {
        let mut ch = l.accept(&hello("server")).unwrap();
        assert_eq!(ch.peer.username, "client");
        assert_eq!(ch.peer_key, client_pub);
        let got = ch.recv().unwrap();
        ch.send(&got).unwrap();
    });
    let mut ch = connect(&inv, &client_key, &hello("client")).unwrap();
    assert_eq!(ch.peer.username, "server");
    assert_eq!(ch.peer_key, server_key.public());
    let big: Vec<u8> = (0..1_000_000u32).map(|i| i as u8).collect();
    ch.send(&big).unwrap();
    assert_eq!(ch.recv().unwrap(), big);
    server.join().unwrap();
}

#[test]
fn a_copy_sized_frame_reaches_a_slow_reader() {
    let (l, inv, _) = listen();
    let client_key = DeviceKey::generate();
    let server = thread::spawn(move || {
        let mut ch = l.accept(&hello("server")).unwrap();
        // The sender fills the socket buffers before anyone reads.
        thread::sleep(std::time::Duration::from_millis(500));
        ch.recv().unwrap()
    });
    let mut ch = connect(&inv, &client_key, &hello("client")).unwrap();
    let big: Vec<u8> = (0..8u32 << 20).map(|i| (i % 251) as u8).collect();
    ch.send(&big).unwrap();
    assert_eq!(server.join().unwrap(), big);
}

#[test]
fn wrong_code_fails_the_handshake() {
    let (l, mut inv, _) = listen();
    let stop = l.stop_flag();
    let server = thread::spawn(move || l.accept(&hello("server")));
    inv.code[0] ^= 1;
    let e = connect(&inv, &DeviceKey::generate(), &hello("client"))
        .err()
        .unwrap();
    assert!(
        matches!(e, SyncError::Handshake | SyncError::Closed),
        "{e:?}"
    );
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    assert!(matches!(
        server.join().unwrap().err().unwrap(),
        SyncError::Stopped
    ));
}

#[test]
fn a_different_device_answering_is_refused() {
    let (l, mut inv, _) = listen();
    let stop = l.stop_flag();
    let server = thread::spawn(move || l.accept(&hello("server")));
    inv.key = DeviceKey::generate().public();
    let e = connect(&inv, &DeviceKey::generate(), &hello("client"))
        .err()
        .unwrap();
    assert!(matches!(e, SyncError::WrongDevice), "{e:?}");
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    let _ = server.join();
}

#[test]
fn repeated_bad_codes_burn_the_invite() {
    let (l, mut inv, _) = listen();
    let server = thread::spawn(move || l.accept(&hello("server")));
    inv.code[0] ^= 1;
    for _ in 0..5 {
        let _ = connect(&inv, &DeviceKey::generate(), &hello("client"));
    }
    assert!(matches!(
        server.join().unwrap().err().unwrap(),
        SyncError::TooManyAttempts
    ));
}

#[test]
fn a_bad_hello_is_a_protocol_error() {
    let (l, inv, _) = listen();
    let server = thread::spawn(move || l.accept(&hello("server")));
    let _ = connect(&inv, &DeviceKey::generate(), &hello("Bad Name!"));
    assert!(matches!(
        server.join().unwrap().err().unwrap(),
        SyncError::Protocol(_)
    ));
}

#[test]
fn nobody_listening_is_unreachable() {
    let (l, inv, _) = listen();
    drop(l);
    let e = connect(&inv, &DeviceKey::generate(), &hello("client"))
        .err()
        .unwrap();
    assert!(
        matches!(e, SyncError::Unreachable | SyncError::Timeout),
        "{e:?}"
    );
}

#[test]
fn invites_parse_strictly() {
    let inv = Invite {
        addr: "192.168.1.20:47000".parse().unwrap(),
        code: [7; 32],
        key: [9; 32],
    };
    assert_eq!(Invite::parse(&inv.to_text()).unwrap(), inv);
    let text = inv.to_text();
    for bad in [
        text.replace("192.168.1.20", "8.8.8.8"),
        text.replace("192.168.1.20", "127.0.0.1"),
        text.replace(":47000", ":0"),
        text.replace("azu-sync:1", "azu-sync:2"),
        format!("{text};x=1"),
        text[..text.len() - 2].to_string(),
        "https://example.com".into(),
    ] {
        assert!(Invite::parse(&bad).is_err(), "{bad}");
    }
}

#[test]
fn device_keys_round_trip_and_fingerprint() {
    let k = DeviceKey::generate();
    let back = DeviceKey::from_bytes(&k.to_bytes()).unwrap();
    assert_eq!(back.public(), k.public());
    assert_eq!(k.fingerprint().len(), 19);
    assert!(DeviceKey::from_bytes(&[0; 10]).is_none());
}

#[test]
fn importer_hello_carries_no_identity_and_waiting_recv_works() {
    let (l, inv, _) = listen();
    let server = thread::spawn(move || {
        let mut ch = l.accept(&hello("server")).unwrap();
        assert!(ch.peer.import);
        assert!(ch.peer.profile_id.is_empty());
        thread::sleep(std::time::Duration::from_millis(300));
        ch.send(b"later").unwrap();
    });
    let mut ch = connect(
        &inv,
        &DeviceKey::generate(),
        &Hello::importer("New phone".into()),
    )
    .unwrap();
    let got = ch.recv_waiting(std::time::Duration::from_secs(5)).unwrap();
    assert_eq!(got, b"later");
    server.join().unwrap();
}

#[test]
fn an_importer_hello_with_an_identity_is_refused() {
    let (l, inv, _) = listen();
    let server = thread::spawn(move || l.accept(&hello("server")));
    let mut h = hello("client");
    h.import = true;
    let _ = connect(&inv, &DeviceKey::generate(), &h);
    assert!(matches!(
        server.join().unwrap().err().unwrap(),
        SyncError::Protocol(_)
    ));
}

#[test]
fn a_peer_that_leaves_is_reported_as_closed() {
    let (l, inv, _) = listen();
    let server = thread::spawn(move || drop(l.accept(&hello("server")).unwrap()));
    let mut ch = connect(&inv, &DeviceKey::generate(), &hello("client")).unwrap();
    server.join().unwrap();
    assert!(matches!(ch.recv().unwrap_err(), SyncError::Closed));
}

#[test]
fn the_sync_link_moves_only_from_a_linked_device_to_an_unlinked_one() {
    let with = |linked: bool| {
        let mut h = hello("neo");
        h.linked = linked;
        h
    };
    assert_eq!(link_role(&with(true), &with(false)), LinkRole::Offer);
    assert_eq!(link_role(&with(false), &with(true)), LinkRole::Await);
    assert_eq!(link_role(&with(true), &with(true)), LinkRole::None);
    assert_eq!(link_role(&with(false), &with(false)), LinkRole::None);
    // A build from before this sends none of the new fields: neither side waits.
    let old: Hello = serde_json::from_str(
        r#"{"version":1,"profileId":"0123456789abcdef0123456789abcdef","username":"neo","deviceName":"Old"}"#,
    )
    .unwrap();
    assert!(!old.copy_receipt && !old.link_share && !old.linked);
    assert_eq!(link_role(&with(true), &old), LinkRole::None);
    let importer = Hello::importer("New".into());
    assert_eq!(link_role(&with(true), &importer), LinkRole::None);
}
