//! QR + Wi-Fi sync transport (DESIGN.md §9.3.1). Moves bytes between two devices on the same
//! network over an authenticated, encrypted channel. It knows nothing of profiles or ops: the
//! app checks the peer's `Hello` and decides what to send.
//!
//! Handshake: Noise `XXpsk3` with the invite's one-time code as the pre-shared key. Only a
//! device that saw the QR can finish it, and the scanner also checks that the responder's
//! static key is the one in the QR, so another device on the Wi-Fi cannot answer instead.

use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const NOISE: &str = "Noise_XXpsk3_25519_ChaChaPoly_BLAKE2s";
const SCHEME: &str = "azu-sync:1";
const PROTOCOL_VERSION: u32 = 1;
/// Largest message the app may send in one frame.
pub const MAX_FRAME: usize = 16 * 1024 * 1024;
/// Noise caps a message at 65535 bytes; 16 of them are the tag.
const CHUNK: usize = 65_535 - 16;

/// How long the QR stays valid and the listener stays open.
pub const INVITE_TTL: Duration = Duration::from_secs(5 * 60);
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// Per read or write: a stalled peer fails the session instead of hanging it.
pub const IO_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_ATTEMPTS: u32 = 3;
/// Failed handshakes before the listener burns the code and stops.
const MAX_FAILED_HANDSHAKES: u32 = 5;

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error("The other device did not answer in time.")]
    Timeout,
    #[error(
        "Could not reach the other device. Check that both are on the same Wi-Fi (not a guest network), turn off any VPN, and on a Windows PC allow Questline in Windows Firewall."
    )]
    Unreachable,
    #[error("The other device stopped, or the connection dropped. Try again on both devices.")]
    Closed,
    #[error("The connection could not be secured.")]
    Handshake,
    #[error("A different device answered. Scan the code again.")]
    WrongDevice,
    #[error("Too many failed tries. Show a new code.")]
    TooManyAttempts,
    #[error("Stopped.")]
    Stopped,
    #[error("That code is not an Azu sync code.")]
    BadInvite,
    #[error("The other device sent something unexpected: {0}")]
    Protocol(String),
    #[error("Network error: {0}")]
    Io(String),
}

impl SyncError {
    pub fn code(&self) -> &'static str {
        match self {
            SyncError::Timeout => "timeout",
            SyncError::Unreachable => "unreachable",
            SyncError::Closed => "closed",
            SyncError::Handshake => "handshake",
            SyncError::WrongDevice => "wrong_device",
            SyncError::TooManyAttempts => "too_many_attempts",
            SyncError::Stopped => "stopped",
            SyncError::BadInvite => "bad_invite",
            SyncError::Protocol(_) => "protocol",
            SyncError::Io(_) => "io",
        }
    }
}

fn io(e: std::io::Error) -> SyncError {
    match e.kind() {
        ErrorKind::TimedOut | ErrorKind::WouldBlock => SyncError::Timeout,
        ErrorKind::UnexpectedEof
        | ErrorKind::ConnectionReset
        | ErrorKind::ConnectionAborted
        | ErrorKind::BrokenPipe => SyncError::Closed,
        _ => SyncError::Io(e.to_string()),
    }
}

fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    // No randomness means no safe keys or codes: there is no fallback.
    getrandom::fill(&mut b).expect("system random source");
    b
}

/// This device's long-term X25519 key pair. The app keeps the private half in platform
/// secret storage; it never reaches the webview.
#[derive(Clone)]
pub struct DeviceKey {
    private: [u8; 32],
    public: [u8; 32],
}

impl DeviceKey {
    pub fn generate() -> DeviceKey {
        let kp = snow::Builder::new(NOISE.parse().expect("valid noise params"))
            .generate_keypair()
            .expect("x25519 key generation");
        DeviceKey {
            private: kp.private.as_slice().try_into().expect("32-byte key"),
            public: kp.public.as_slice().try_into().expect("32-byte key"),
        }
    }

    /// Stored form: private then public, 64 bytes.
    pub fn to_bytes(&self) -> [u8; 64] {
        let mut b = [0u8; 64];
        b[..32].copy_from_slice(&self.private);
        b[32..].copy_from_slice(&self.public);
        b
    }

    pub fn from_bytes(b: &[u8]) -> Option<DeviceKey> {
        if b.len() != 64 {
            return None;
        }
        Some(DeviceKey {
            private: b[..32].try_into().ok()?,
            public: b[32..].try_into().ok()?,
        })
    }

    pub fn public(&self) -> [u8; 32] {
        self.public
    }

    /// Short form shown in Settings so two people can compare devices by eye.
    pub fn fingerprint(&self) -> String {
        fingerprint(&self.public)
    }
}

pub fn fingerprint(public: &[u8; 32]) -> String {
    hex::encode_upper(&public[..8])
        .as_bytes()
        .chunks(4)
        .map(|c| std::str::from_utf8(c).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("-")
}

/// What the QR carries: where to connect, the one-time code and the showing device's key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Invite {
    pub addr: SocketAddr,
    pub code: [u8; 32],
    pub key: [u8; 32],
}

/// Private IPv4 ranges only: a QR must never point the scanner at the internet.
pub fn is_lan(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private(),
        IpAddr::V6(_) => false,
    }
}

impl Invite {
    pub fn to_text(&self) -> String {
        format!(
            "{SCHEME};a={};c={};k={}",
            self.addr,
            hex::encode(self.code),
            hex::encode(self.key)
        )
    }

    /// Strict: scanned text is untrusted input.
    pub fn parse(text: &str) -> Result<Invite, SyncError> {
        let bad = || SyncError::BadInvite;
        let mut parts = text.trim().split(';');
        if parts.next() != Some(SCHEME) {
            return Err(bad());
        }
        let mut field = |name: &str| {
            parts
                .next()
                .and_then(|p| p.strip_prefix(name))
                .and_then(|p| p.strip_prefix('='))
                .ok_or_else(bad)
        };
        let addr: SocketAddr = field("a")?.parse().map_err(|_| bad())?;
        let code = hex32(field("c")?).ok_or_else(bad)?;
        let key = hex32(field("k")?).ok_or_else(bad)?;
        if parts.next().is_some() || !is_lan(addr.ip()) || addr.port() == 0 {
            return Err(bad());
        }
        Ok(Invite { addr, code, key })
    }
}

fn hex32(s: &str) -> Option<[u8; 32]> {
    let mut b = [0u8; 32];
    hex::decode_to_slice(s, &mut b).ok()?;
    Some(b)
}

/// First message each way after the handshake. The app matches profiles on it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub version: u32,
    pub profile_id: String,
    pub username: String,
    pub device_name: String,
    /// A device with no profile yet, asking for a full copy ("Import existing profile").
    /// It then has no `profile_id` or `username` to send.
    #[serde(default)]
    pub import: bool,
    /// This build sends, and expects, one more frame after an import's copy: the profile's
    /// cloud sync link. Older builds leave it out, and then neither side uses the frame.
    #[serde(default)]
    pub cloud_link: bool,
    /// This build says when it is ready for a whole-profile copy, and whether it saved it.
    /// Older builds leave it out, and then a copy moves without either frame.
    #[serde(default)]
    pub copy_receipt: bool,
    /// This build can pass the cloud sync link between two devices that have the profile.
    #[serde(default)]
    pub link_share: bool,
    /// This build reads field clocks in a whole-profile copy.
    #[serde(default)]
    pub field_clocks: bool,
    /// The open profile already has online sync.
    #[serde(default)]
    pub linked: bool,
}

/// What to do about the cloud sync link after two devices with one profile have synced. Both
/// ends work it out from the same two hellos, so neither waits for a frame the other will
/// not send.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkRole {
    /// This device has the link: ask its person, then send it (or a refusal).
    Offer,
    /// The other device has it: wait for its answer.
    Await,
    None,
}

pub fn link_role(mine: &Hello, peer: &Hello) -> LinkRole {
    if mine.import || peer.import || !mine.link_share || !peer.link_share {
        return LinkRole::None;
    }
    match (mine.linked, peer.linked) {
        (true, false) => LinkRole::Offer,
        (false, true) => LinkRole::Await,
        // Both or neither: nothing to do, and an existing link is never replaced.
        _ => LinkRole::None,
    }
}

impl Hello {
    pub fn new(profile_id: String, username: String, device_name: String) -> Hello {
        Hello {
            version: PROTOCOL_VERSION,
            profile_id,
            username,
            device_name,
            import: false,
            cloud_link: true,
            copy_receipt: true,
            link_share: true,
            field_clocks: true,
            linked: false,
        }
    }

    pub fn importer(device_name: String) -> Hello {
        Hello {
            version: PROTOCOL_VERSION,
            profile_id: String::new(),
            username: String::new(),
            device_name,
            import: true,
            cloud_link: true,
            copy_receipt: true,
            link_share: true,
            field_clocks: true,
            linked: false,
        }
    }

    fn check(self) -> Result<Hello, SyncError> {
        let id_ok =
            self.profile_id.len() == 32 && self.profile_id.bytes().all(|b| b.is_ascii_hexdigit());
        let name_ok = (1..=20).contains(&self.username.len())
            && self
                .username
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'.');
        if self.version != PROTOCOL_VERSION {
            return Err(SyncError::Protocol(
                "a different app version; update both devices".into(),
            ));
        }
        let identity_ok = if self.import {
            self.profile_id.is_empty() && self.username.is_empty()
        } else {
            id_ok && name_ok
        };
        if !identity_ok || self.device_name.chars().count() > 64 {
            return Err(SyncError::Protocol("bad hello".into()));
        }
        Ok(self)
    }
}

/// An open, encrypted session with one peer.
pub struct Channel {
    stream: TcpStream,
    noise: snow::TransportState,
    pub peer: Hello,
    pub peer_key: [u8; 32],
}

impl Channel {
    pub fn send(&mut self, msg: &[u8]) -> Result<(), SyncError> {
        send_frame(&mut self.stream, &mut self.noise, msg)
    }

    pub fn recv(&mut self) -> Result<Vec<u8>, SyncError> {
        recv_frame(&mut self.stream, &mut self.noise)
    }

    /// Like `recv`, but waits up to `wait` for the frame to start, for a peer whose user is
    /// still deciding. Once a frame starts, the normal per-read timeout applies again.
    pub fn recv_waiting(&mut self, wait: Duration) -> Result<Vec<u8>, SyncError> {
        self.stream.set_read_timeout(Some(wait)).map_err(io)?;
        let mut first = [0u8; 1];
        let got = self.stream.read_exact(&mut first);
        self.stream.set_read_timeout(Some(IO_TIMEOUT)).map_err(io)?;
        got.map_err(io)?;
        recv_frame_after(&mut self.stream, &mut self.noise, first[0])
    }

    /// A handle that can cut the connection from another thread, ending a blocked read.
    pub fn closer(&self) -> Result<Closer, SyncError> {
        Ok(Closer(self.stream.try_clone().map_err(io)?))
    }
}

pub struct Closer(TcpStream);

impl Closer {
    pub fn close(&self) {
        let _ = self.0.shutdown(std::net::Shutdown::Both);
    }
}

/// Frame: plaintext length (u32 BE), then chunks of `u16 length + Noise message`. Every chunk
/// is authenticated with a sequential nonce, so a cut, reordered or altered frame fails.
fn send_frame(
    w: &mut TcpStream,
    noise: &mut snow::TransportState,
    msg: &[u8],
) -> Result<(), SyncError> {
    if msg.len() > MAX_FRAME {
        return Err(SyncError::Protocol("message too large".into()));
    }
    // Written one Noise chunk at a time: a single multi-megabyte send can fail on Windows
    // with WSAENOBUFS ("lacked sufficient buffer space or ... a queue was full").
    w.write_all(&(msg.len() as u32).to_be_bytes()).map_err(io)?;
    let mut buf = vec![0u8; 65_535];
    let mut out = Vec::with_capacity(65_537);
    for chunk in msg.chunks(CHUNK) {
        let n = noise
            .write_message(chunk, &mut buf)
            .map_err(|_| SyncError::Handshake)?;
        out.clear();
        out.extend_from_slice(&(n as u16).to_be_bytes());
        out.extend_from_slice(&buf[..n]);
        w.write_all(&out).map_err(io)?;
    }
    w.flush().map_err(io)
}

fn recv_frame(r: &mut TcpStream, noise: &mut snow::TransportState) -> Result<Vec<u8>, SyncError> {
    let mut first = [0u8; 1];
    r.read_exact(&mut first).map_err(io)?;
    recv_frame_after(r, noise, first[0])
}

fn recv_frame_after(
    r: &mut TcpStream,
    noise: &mut snow::TransportState,
    first: u8,
) -> Result<Vec<u8>, SyncError> {
    let mut len = [first, 0, 0, 0];
    r.read_exact(&mut len[1..]).map_err(io)?;
    let total = u32::from_be_bytes(len) as usize;
    if total > MAX_FRAME {
        return Err(SyncError::Protocol("message too large".into()));
    }
    let mut msg = Vec::with_capacity(total);
    let mut cipher = vec![0u8; 65_535];
    let mut plain = vec![0u8; 65_535];
    while msg.len() < total {
        let mut l = [0u8; 2];
        r.read_exact(&mut l).map_err(io)?;
        let n = u16::from_be_bytes(l) as usize;
        r.read_exact(&mut cipher[..n]).map_err(io)?;
        let m = noise
            .read_message(&cipher[..n], &mut plain)
            .map_err(|_| SyncError::Handshake)?;
        if m == 0 || msg.len() + m > total {
            return Err(SyncError::Protocol("bad frame".into()));
        }
        msg.extend_from_slice(&plain[..m]);
    }
    Ok(msg)
}

/// Handshake messages are small; a u16 length prefix is enough.
fn send_hs(w: &mut TcpStream, msg: &[u8]) -> Result<(), SyncError> {
    let mut out = (msg.len() as u16).to_be_bytes().to_vec();
    out.extend_from_slice(msg);
    w.write_all(&out).map_err(io)
}

fn recv_hs(r: &mut TcpStream) -> Result<Vec<u8>, SyncError> {
    let mut l = [0u8; 2];
    r.read_exact(&mut l).map_err(io)?;
    let mut b = vec![0u8; u16::from_be_bytes(l) as usize];
    r.read_exact(&mut b).map_err(io)?;
    Ok(b)
}

fn builder<'a>(key: &'a DeviceKey, code: &'a [u8; 32]) -> Result<snow::Builder<'a>, SyncError> {
    snow::Builder::new(NOISE.parse().map_err(|_| SyncError::Handshake)?)
        .local_private_key(&key.private)
        .and_then(|b| b.psk(3, code))
        .map_err(|_| SyncError::Handshake)
}

fn hello_exchange(
    stream: &mut TcpStream,
    noise: &mut snow::TransportState,
    mine: &Hello,
    first: bool,
) -> Result<Hello, SyncError> {
    let out = serde_json::to_vec(mine).map_err(|e| SyncError::Protocol(e.to_string()))?;
    let parse = |b: Vec<u8>| -> Result<Hello, SyncError> {
        serde_json::from_slice::<Hello>(&b)
            .map_err(|_| SyncError::Protocol("bad hello".into()))?
            .check()
    };
    if first {
        send_frame(stream, noise, &out)?;
        parse(recv_frame(stream, noise)?)
    } else {
        let peer = parse(recv_frame(stream, noise)?)?;
        send_frame(stream, noise, &out)?;
        Ok(peer)
    }
}

fn prepare(stream: &TcpStream) -> Result<(), SyncError> {
    stream.set_nodelay(true).map_err(io)?;
    stream.set_read_timeout(Some(IO_TIMEOUT)).map_err(io)?;
    stream.set_write_timeout(Some(IO_TIMEOUT)).map_err(io)
}

/// The showing side: open while its QR is on screen, for one session at most.
pub struct Listener {
    inner: TcpListener,
    key: DeviceKey,
    code: [u8; 32],
    deadline: Instant,
    stop: Arc<AtomicBool>,
}

impl Listener {
    /// Binds `ip` on a free port and returns the invite to show as a QR.
    pub fn bind(ip: Ipv4Addr, key: DeviceKey) -> Result<(Listener, Invite), SyncError> {
        let inner = TcpListener::bind((ip, 0)).map_err(io)?;
        inner.set_nonblocking(true).map_err(io)?;
        let addr = inner.local_addr().map_err(io)?;
        let code = random::<32>();
        let invite = Invite {
            addr,
            code,
            key: key.public,
        };
        Ok((
            Listener {
                inner,
                key,
                code,
                deadline: Instant::now() + INVITE_TTL,
                stop: Arc::new(AtomicBool::new(false)),
            },
            invite,
        ))
    }

    /// Set to stop `accept` early (the user closed the QR screen).
    pub fn stop_flag(&self) -> Arc<AtomicBool> {
        self.stop.clone()
    }

    /// Waits for the scanner. Strangers who fail the handshake are dropped; after
    /// `MAX_FAILED_HANDSHAKES` the code is spent. Consumes the listener: one session per code.
    pub fn accept(self, mine: &Hello) -> Result<Channel, SyncError> {
        let mut failed = 0;
        loop {
            if self.stop.load(Ordering::Relaxed) {
                return Err(SyncError::Stopped);
            }
            if Instant::now() >= self.deadline {
                return Err(SyncError::Timeout);
            }
            let stream = match self.inner.accept() {
                Ok((s, _)) => s,
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Err(e) => return Err(io(e)),
            };
            match self.respond(stream, mine) {
                Ok(ch) => return Ok(ch),
                Err(e @ SyncError::Protocol(_)) => return Err(e),
                Err(_) => {
                    failed += 1;
                    if failed >= MAX_FAILED_HANDSHAKES {
                        return Err(SyncError::TooManyAttempts);
                    }
                }
            }
        }
    }

    fn respond(&self, mut stream: TcpStream, mine: &Hello) -> Result<Channel, SyncError> {
        stream.set_nonblocking(false).map_err(io)?;
        prepare(&stream)?;
        let mut hs = builder(&self.key, &self.code)?
            .build_responder()
            .map_err(|_| SyncError::Handshake)?;
        let mut buf = vec![0u8; 1024];
        hs.read_message(&recv_hs(&mut stream)?, &mut buf)
            .map_err(|_| SyncError::Handshake)?;
        let n = hs
            .write_message(&[], &mut buf)
            .map_err(|_| SyncError::Handshake)?;
        send_hs(&mut stream, &buf[..n])?;
        // The PSK is checked here: a peer without the code fails on this message.
        hs.read_message(&recv_hs(&mut stream)?, &mut buf)
            .map_err(|_| SyncError::Handshake)?;
        let peer_key = remote_key(&hs)?;
        let mut noise = hs.into_transport_mode().map_err(|_| SyncError::Handshake)?;
        let peer = hello_exchange(&mut stream, &mut noise, mine, false)?;
        Ok(Channel {
            stream,
            noise,
            peer,
            peer_key,
        })
    }
}

fn remote_key(hs: &snow::HandshakeState) -> Result<[u8; 32], SyncError> {
    hs.get_remote_static()
        .and_then(|k| k.try_into().ok())
        .ok_or(SyncError::Handshake)
}

/// The scanning side. Retries only the TCP connect, with backoff and jitter; a failed
/// handshake is never retried, since the code may be under attack.
pub fn connect(invite: &Invite, key: &DeviceKey, mine: &Hello) -> Result<Channel, SyncError> {
    let mut last = SyncError::Unreachable;
    for attempt in 0..CONNECT_ATTEMPTS {
        if attempt > 0 {
            let jitter = u64::from(random::<1>()[0]) % 200;
            std::thread::sleep(Duration::from_millis((300 << attempt) + jitter));
        }
        match TcpStream::connect_timeout(&invite.addr, CONNECT_TIMEOUT) {
            Ok(stream) => return initiate(stream, invite, key, mine),
            Err(e) => {
                last = match e.kind() {
                    ErrorKind::TimedOut => SyncError::Timeout,
                    _ => SyncError::Unreachable,
                }
            }
        }
    }
    Err(last)
}

fn initiate(
    mut stream: TcpStream,
    invite: &Invite,
    key: &DeviceKey,
    mine: &Hello,
) -> Result<Channel, SyncError> {
    prepare(&stream)?;
    let mut hs = builder(key, &invite.code)?
        .build_initiator()
        .map_err(|_| SyncError::Handshake)?;
    let mut buf = vec![0u8; 1024];
    let n = hs
        .write_message(&[], &mut buf)
        .map_err(|_| SyncError::Handshake)?;
    send_hs(&mut stream, &buf[..n])?;
    hs.read_message(&recv_hs(&mut stream)?, &mut buf)
        .map_err(|_| SyncError::Handshake)?;
    let peer_key = remote_key(&hs)?;
    if peer_key != invite.key {
        return Err(SyncError::WrongDevice);
    }
    let n = hs
        .write_message(&[], &mut buf)
        .map_err(|_| SyncError::Handshake)?;
    send_hs(&mut stream, &buf[..n])?;
    let mut noise = hs.into_transport_mode().map_err(|_| SyncError::Handshake)?;
    let peer = hello_exchange(&mut stream, &mut noise, mine, true)?;
    Ok(Channel {
        stream,
        noise,
        peer,
        peer_key,
    })
}
