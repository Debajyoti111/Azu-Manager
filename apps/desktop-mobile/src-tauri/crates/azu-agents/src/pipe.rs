//! The named pipe between the stdio process and the running app. Only the current Windows user
//! may open it, remote clients are refused, and the first instance is claimed exclusively so no
//! other program can take the name while the app holds it. No network port is opened.

use std::ffi::c_void;
use std::io;
use std::os::windows::io::AsRawHandle;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};
use tokio::sync::Semaphore;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree};
use windows::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo,
    SDDL_REVISION_1, SE_KERNEL_OBJECT,
};
use windows::Win32::Security::{
    GetTokenInformation, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows::core::{HSTRING, PWSTR};

use crate::broker::{Broker, Host};
use crate::wire::{MAX_REPLY_BYTES, MAX_REQUEST_BYTES, Reply, Request};

const CONNECTIONS: usize = 16;
const READ_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
/// Waits between attempts to reopen the pipe: doubling, never longer than the second.
const RETRY_FIRST: Duration = Duration::from_millis(100);
const RETRY_MAX: Duration = Duration::from_secs(5);
/// ERROR_PIPE_BUSY: every instance is taken for a moment.
const PIPE_BUSY: i32 = 231;

fn win(e: windows::core::Error) -> io::Error {
    io::Error::other(e.message())
}

/// # Safety
/// `sid` must point at a valid SID.
unsafe fn sid_string(sid: PSID) -> io::Result<String> {
    let mut text = PWSTR::null();
    // SAFETY: the caller's SID is valid; the string is copied, then freed as documented.
    unsafe {
        ConvertSidToStringSidW(sid, &mut text).map_err(win)?;
        let out = text.to_string().map_err(io::Error::other);
        let _ = LocalFree(Some(HLOCAL(text.0.cast())));
        out
    }
}

/// The SID of the user this process runs as.
pub fn current_user_sid() -> io::Result<String> {
    let mut token = HANDLE::default();
    // SAFETY: the pseudo handle needs no close; `token` is closed below.
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).map_err(win)? };
    // Room for TOKEN_USER and the largest SID, aligned for both.
    let mut buffer = [0u64; 16];
    let mut length = 0u32;
    // SAFETY: the buffer is writable for the size passed and outlives the SID read from it.
    let result = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            Some(buffer.as_mut_ptr().cast()),
            size_of_val(&buffer) as u32,
            &mut length,
        )
        .map_err(win)
        .and_then(|()| sid_string((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid))
    };
    // SAFETY: opened above, closed once.
    let _ = unsafe { CloseHandle(token) };
    result
}

/// One name per app identifier and Windows user.
pub fn pipe_name(identifier: &str) -> io::Result<String> {
    Ok(format!(
        r"\\.\pipe\{identifier}.agent.{}",
        current_user_sid()?
    ))
}

fn create(name: &str, sid: &str, first: bool, instances: usize) -> io::Result<NamedPipeServer> {
    // Owner and the only allowed principal: this user.
    let sddl = HSTRING::from(format!("O:{sid}D:P(A;;GA;;;{sid})"));
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    // SAFETY: the SDDL string is NUL terminated; the descriptor is freed below.
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            &sddl,
            SDDL_REVISION_1,
            &mut descriptor,
            None,
        )
        .map_err(win)?;
    }
    let mut attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.0,
        bInheritHandle: false.into(),
    };
    // SAFETY: `attributes` and its descriptor live until the pipe has been created.
    let pipe = unsafe {
        ServerOptions::new()
            .first_pipe_instance(first)
            .max_instances(instances)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(
                name,
                std::ptr::from_mut(&mut attributes).cast::<c_void>(),
            )
    };
    // SAFETY: allocated by the conversion above, freed once.
    let _ = unsafe { LocalFree(Some(HLOCAL(descriptor.0))) };
    pipe
}

pub struct Listener {
    name: String,
    sid: String,
    first: NamedPipeServer,
    instances: usize,
    healthy: Arc<AtomicBool>,
}

impl Listener {
    /// Fails when the name is already taken. Call inside a tokio runtime.
    pub fn bind(name: &str) -> io::Result<Self> {
        // One more than are served at a time, for the instance that waits.
        Self::bind_limited(name, CONNECTIONS + 1)
    }

    /// `bind` with room for only `instances` pipes, which tests use to make reopening fail.
    pub fn bind_limited(name: &str, instances: usize) -> io::Result<Self> {
        let sid = current_user_sid()?;
        Ok(Listener {
            first: create(name, &sid, true, instances)?,
            name: name.to_string(),
            sid,
            instances,
            healthy: Arc::new(AtomicBool::new(true)),
        })
    }

    /// False while no new connection can be accepted.
    pub fn health(&self) -> Arc<AtomicBool> {
        self.healthy.clone()
    }

    /// Accepts connections for as long as the app runs.
    pub async fn run(self, broker: Arc<Broker>, host: Arc<dyn Host>) {
        let slots = Arc::new(Semaphore::new(CONNECTIONS));
        let mut pipe = Some(self.first);
        let mut wait = RETRY_FIRST;
        loop {
            let Some(current) = pipe.take() else {
                // While no instance of ours is left, only an exclusive one may be opened, so we
                // never join a pipe someone else made under the name.
                let alone = slots.available_permits() == CONNECTIONS;
                match create(&self.name, &self.sid, alone, self.instances) {
                    Ok(next) => {
                        pipe = Some(next);
                        wait = RETRY_FIRST;
                        self.healthy.store(true, Ordering::SeqCst);
                    }
                    Err(e) => {
                        eprintln!("assistant pipe: {e}; trying again");
                        self.healthy.store(false, Ordering::SeqCst);
                        tokio::time::sleep(wait).await;
                        wait = (wait * 2).min(RETRY_MAX);
                    }
                }
                continue;
            };
            let Ok(slot) = slots.clone().acquire_owned().await else {
                return;
            };
            let connected = current.connect().await;
            // The next instance exists before this one is served, so the name stays ours.
            pipe = create(&self.name, &self.sid, false, self.instances).ok();
            if pipe.is_none() {
                self.healthy.store(false, Ordering::SeqCst);
            }
            if connected.is_ok() {
                let (broker, host) = (broker.clone(), host.clone());
                tokio::spawn(async move {
                    let _slot = slot;
                    let _ = serve(current, &broker, host.as_ref()).await;
                });
            }
        }
    }
}

async fn serve(pipe: NamedPipeServer, broker: &Broker, host: &dyn Host) -> io::Result<()> {
    let mut pipe = BufReader::new(pipe);
    let mut line = Vec::new();
    tokio::time::timeout(
        READ_TIMEOUT,
        (&mut pipe)
            .take(MAX_REQUEST_BYTES as u64 + 1)
            .read_until(b'\n', &mut line),
    )
    .await
    .map_err(|_| io::ErrorKind::TimedOut)??;
    let reply = if line.len() > MAX_REQUEST_BYTES {
        Reply::error("invalid", "The request is too large.")
    } else {
        match serde_json::from_slice::<Request>(&line) {
            Err(_) => Reply::error("invalid", "The request could not be read."),
            Ok(request) => {
                let mut rest = [0u8; 1];
                tokio::select! {
                    reply = broker.handle(host, request) => reply,
                    // The caller left or sent more than one request: drop, which cancels.
                    _ = pipe.read(&mut rest) => return Ok(()),
                }
            }
        }
    };
    let mut text = serde_json::to_vec(&reply)?;
    if text.len() > MAX_REPLY_BYTES {
        text = serde_json::to_vec(&Reply::error(
            "too_large",
            "The answer is too large. Ask for fewer items.",
        ))?;
    }
    text.push(b'\n');
    tokio::time::timeout(WRITE_TIMEOUT, async {
        pipe.write_all(&text).await?;
        // Wait for the caller to close, so nothing it has not read is thrown away.
        let _ = pipe.read(&mut [0u8; 1]).await;
        io::Result::Ok(())
    })
    .await
    .map_err(|_| io::ErrorKind::TimedOut)??;
    Ok(())
}

/// Whether the pipe we opened belongs to this user. Another account that squats the name while
/// the app is closed must not be handed a token.
fn owned_by(handle: HANDLE, sid: &str) -> io::Result<bool> {
    let mut owner = PSID::default();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    // SAFETY: the handle is open; `owner` points into `descriptor`, freed after use.
    unsafe {
        GetSecurityInfo(
            handle,
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION,
            Some(&mut owner),
            None,
            None,
            None,
            Some(&mut descriptor),
        )
        .ok()
        .map_err(win)?;
        let found = sid_string(owner);
        let _ = LocalFree(Some(HLOCAL(descriptor.0)));
        Ok(found? == sid)
    }
}

/// Sends one request and waits for its answer.
pub async fn call(name: &str, request: &Request, timeout: Duration) -> Reply {
    let not_running = || {
        Reply::error(
            "not_running",
            "Questline is not reachable. Open the Questline app on this PC, unlock your profile, and check that Connect AI assistants is on in Settings. Nothing was changed.",
        )
    };
    let mut tries = 0;
    let pipe = loop {
        match ClientOptions::new().open(name) {
            Ok(p) => break p,
            Err(e) if e.raw_os_error() == Some(PIPE_BUSY) && tries < 40 => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Err(e) if e.raw_os_error() == Some(PIPE_BUSY) => {
                return Reply::error("busy", "Questline is busy. Nothing was changed. Try again.");
            }
            Err(_) => return not_running(),
        }
    };
    let trusted = current_user_sid()
        .and_then(|sid| owned_by(HANDLE(pipe.as_raw_handle()), &sid))
        .unwrap_or(false);
    if !trusted {
        return not_running();
    }
    let exchange = async {
        let mut pipe = BufReader::new(pipe);
        let mut text = serde_json::to_vec(request)?;
        if text.len() >= MAX_REQUEST_BYTES {
            return Ok(Reply::error("invalid", "The request is too large."));
        }
        text.push(b'\n');
        pipe.write_all(&text).await?;
        let mut line = Vec::new();
        (&mut pipe)
            .take(MAX_REPLY_BYTES as u64 + 2)
            .read_until(b'\n', &mut line)
            .await?;
        Ok::<Reply, io::Error>(serde_json::from_slice(&line)?)
    };
    let lost = || {
        Reply::error(
            "outcome_unknown",
            "The connection to Questline broke before it answered. The change may have been applied: list the items before trying again.",
        )
    };
    match tokio::time::timeout(timeout, exchange).await {
        Ok(Ok(reply)) => reply,
        _ => lost(),
    }
}
