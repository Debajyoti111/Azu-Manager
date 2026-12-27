//! The app's side of agent access (docs/AGENT_ACCESS.md): the Settings commands, and the three
//! commands with which the webview serves tool calls. The webview executes each call through the
//! same TaskService as the screens, so this file never touches the database.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use azu_agents::broker::{Broker, Claimed, Host, Overview, Profile};
use azu_agents::pipe::{Listener, pipe_name};
use azu_agents::tools::Level;
use azu_agents::wire::Reply;
use azu_agents::{bundle, store};
use serde_json::Value;
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::{DbState, accounts};
use serde::Serialize;
use tauri::{AppHandle, Runtime};

/// Sent to the main window with the id of a waiting request.
const EVENT: &str = "agent-request";

#[derive(Debug, Serialize)]
pub struct AgentError {
    code: &'static str,
    message: String,
}

#[derive(Default)]
pub struct AgentState {
    broker: Arc<Broker>,
    /// None until first needed; then the listener's health, or why the pipe was not claimed.
    listening: Mutex<Option<Result<Arc<AtomicBool>, String>>>,
}

fn error(code: &'static str, message: impl Into<String>) -> AgentError {
    AgentError {
        code,
        message: message.into(),
    }
}

impl From<accounts::AccountError> for AgentError {
    fn from(e: accounts::AccountError) -> Self {
        error(e.code(), e.message())
    }
}

fn store_error(message: String) -> AgentError {
    error("invalid", message)
}

struct AppHost<R: Runtime>(AppHandle<R>);

impl<R: Runtime> Host for AppHost<R> {
    fn profile(&self) -> Option<Profile> {
        open_profile(&self.0)
    }
    fn notify(&self, id: u64) -> bool {
        self.0.emit_to("main", EVENT, id).is_ok()
    }
}

/// The open profile, only when its database opened.
fn open_profile<R: Runtime>(app: &AppHandle<R>) -> Option<Profile> {
    app.state::<DbState>()
        .lock()
        .as_ref()
        .filter(|s| s.db.is_ok())
        .map(|s| Profile {
            account: s.id.clone(),
            dir: s.dir.clone(),
        })
}

fn require_profile<R: Runtime>(app: &AppHandle<R>) -> Result<Profile, AgentError> {
    open_profile(app).ok_or_else(|| error("locked", "No account is open."))
}

/// Why the listener that did start cannot accept anyone just now.
fn health(healthy: &AtomicBool) -> Result<(), String> {
    if healthy.load(Ordering::SeqCst) {
        return Ok(());
    }
    Err(
        "Assistants cannot connect just now. Questline keeps trying; if this stays, restart it."
            .into(),
    )
}

/// Claims the pipe name once. A failure (another Questline owns it) is tried again later.
fn listen<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<AgentState>();
    let mut listening = state.listening.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(Ok(healthy)) = &*listening {
        return health(healthy);
    }
    let result = pipe_name(&app.config().identifier)
        .and_then(|name| {
            // Binding registers with the async runtime, so enter it first.
            let handle = tauri::async_runtime::handle();
            let _guard = handle.inner().enter();
            Listener::bind(&name)
        })
        .map(|listener| {
            let host: Arc<dyn Host> = Arc::new(AppHost(app.clone()));
            let healthy = listener.health();
            tauri::async_runtime::spawn(listener.run(state.broker.clone(), host));
            healthy
        })
        .map_err(|_| {
            "Assistants cannot connect: another Questline window is already serving them."
                .to_string()
        });
    let now = result.as_deref().map_err(String::clone).and_then(health);
    *listening = Some(result);
    now
}

/// The open profile closed: its assistant calls end here.
pub(crate) fn profile_closed<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<AgentState>() {
        state.broker.profile_closed();
    }
}

/// Runs `delete` for a profile with its assistant calls cut and its access file held still.
pub(crate) fn delete_account<R: Runtime, T>(
    app: &AppHandle<R>,
    account: &str,
    delete: impl FnOnce() -> T,
) -> T {
    match app.try_state::<AgentState>() {
        Some(state) => state.broker.delete_account(account, delete),
        None => delete(),
    }
}

/// Asks the open profile's password, when it has one, before access is widened. Returns that
/// profile, and refuses when another was opened while the password was checked.
async fn confirm<R: Runtime>(
    app: &AppHandle<R>,
    password: Option<String>,
) -> Result<Profile, AgentError> {
    let handle = app.clone();
    let checked = tauri::async_runtime::spawn_blocking(move || {
        accounts::confirm_password(&handle, password.as_deref())
    })
    .await
    .map_err(|e| error("internal", e.to_string()))?
    .map_err(AgentError::from)?;
    same_profile(require_profile(app)?, &checked)
}

fn same_profile(open: Profile, checked: &str) -> Result<Profile, AgentError> {
    if open.account == checked {
        return Ok(open);
    }
    Err(error(
        "locked",
        "Another profile was opened while the password was checked. Try again.",
    ))
}

fn exe_path() -> Result<String, AgentError> {
    if let Some(family) = crate::store_edition::family_name() {
        return crate::store_edition::alias_path(family)
            .map(|p| p.display().to_string())
            .map_err(|e| error("io", e.message()));
    }
    std::env::current_exe()
        .map(|p| p.display().to_string())
        .map_err(|e| error("io", e.to_string()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    #[serde(flatten)]
    overview: Overview,
    exe_path: String,
    /// Why assistants cannot connect although access is on.
    problem: Option<String>,
}

#[tauri::command]
pub async fn agent_status<R: Runtime>(app: AppHandle<R>) -> Result<Status, AgentError> {
    let profile = require_profile(&app)?;
    let overview = app
        .state::<AgentState>()
        .broker
        .overview(&profile)
        .map_err(store_error)?;
    let problem = overview.enabled.then(|| listen(&app).err()).flatten();
    Ok(Status {
        overview,
        exe_path: exe_path()?,
        problem,
    })
}

#[tauri::command]
pub async fn agent_set_enabled<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
    password: Option<String>,
) -> Result<(), AgentError> {
    let profile = if enabled {
        confirm(&app, password).await?
    } else {
        require_profile(&app)?
    };
    let state = app.state::<AgentState>();
    state
        .broker
        .set_enabled(&profile, enabled)
        .map_err(store_error)?;
    if enabled {
        // A failure shows in `agent_status`.
        let _ = listen(&app);
    }
    Ok(())
}

#[derive(Serialize)]
pub struct NewConnection {
    id: String,
    /// Shown once; only its hash is kept.
    token: String,
}

#[tauri::command]
pub async fn agent_add<R: Runtime>(
    app: AppHandle<R>,
    name: String,
    level: Level,
    password: Option<String>,
) -> Result<NewConnection, AgentError> {
    let profile = confirm(&app, password).await?;
    let (id, token) = app
        .state::<AgentState>()
        .broker
        .add(&profile, &name, level)
        .map_err(store_error)?;
    Ok(NewConnection { id, token })
}

#[tauri::command]
pub async fn agent_set_level<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    level: Level,
    password: Option<String>,
) -> Result<(), AgentError> {
    let profile = require_profile(&app)?;
    let broker = app.state::<AgentState>().broker.clone();
    let profile = if level > broker.level_of(&profile, &id).map_err(store_error)? {
        confirm(&app, password).await?
    } else {
        profile
    };
    broker.set_level(&profile, &id, level).map_err(store_error)
}

#[tauri::command]
pub fn agent_revoke<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), AgentError> {
    let profile = require_profile(&app)?;
    app.state::<AgentState>()
        .broker
        .revoke(&profile, &id)
        .map_err(store_error)
}

/// Saves the Claude Desktop extension where the person picks. False: cancelled.
#[tauri::command]
pub async fn agent_save_bundle<R: Runtime>(app: AppHandle<R>) -> Result<bool, AgentError> {
    let home = std::env::var("USERPROFILE").ok();
    let path = bundle::portable_path(&exe_path()?, home.as_deref());
    let bytes =
        bundle::build(&path, &app.package_info().version.to_string()).map_err(store_error)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = app
            .dialog()
            .file()
            .set_file_name("questline.mcpb")
            .add_filter("Claude Desktop extension", &["mcpb"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = path.into_path().map_err(|e| error("io", e.to_string()))?;
        std::fs::write(path, bytes).map_err(|e| error("io", e.to_string()))?;
        Ok(true)
    })
    .await
    .map_err(|e| error("internal", e.to_string()))?
}

// ---- serving calls ----

/// The webview listens for requests of the open profile from now on.
#[tauri::command]
pub async fn agent_ready<R: Runtime>(app: AppHandle<R>) -> Result<(), AgentError> {
    let profile = require_profile(&app)?;
    app.state::<AgentState>().broker.set_ready(&profile.account);
    if store::AccessFile::load(&profile.dir).is_ok_and(|f| f.enabled) {
        let _ = listen(&app);
    }
    Ok(())
}

#[tauri::command]
pub fn agent_claim<R: Runtime>(app: AppHandle<R>, id: u64) -> Option<Claimed> {
    app.state::<AgentState>()
        .broker
        .claim(&AppHost(app.clone()), id)
}

#[derive(serde::Deserialize)]
pub struct Outcome {
    ok: bool,
    data: Option<Value>,
    code: Option<String>,
    message: Option<String>,
}

#[tauri::command]
pub fn agent_finish<R: Runtime>(app: AppHandle<R>, id: u64, outcome: Outcome) {
    let reply = if outcome.ok {
        Reply::Ok {
            data: outcome.data.unwrap_or(Value::Null),
        }
    } else {
        // With no code we cannot tell whether it was applied.
        Reply::error(
            outcome.code.as_deref().unwrap_or("maybe_applied"),
            outcome.message.unwrap_or_default(),
        )
    };
    app.state::<AgentState>().broker.finish(id, reply);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_password_check_counts_only_for_the_profile_it_checked() {
        let open = || Profile {
            account: "b".into(),
            dir: Default::default(),
        };
        assert!(same_profile(open(), "b").is_ok());
        assert!(same_profile(open(), "a").is_err_and(|e| e.code == "locked"));
    }
}
