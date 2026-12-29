//! Azu Manager's Tauri shell: opens the database before the webview can query, exposes the
//! narrow IPC commands of DESIGN.md §10.2, and registers the Android plugin.

mod accounts;
#[cfg(windows)]
mod agents;
mod backup;
mod cloud;
mod files;
#[cfg(windows)]
mod opening;
#[cfg(windows)]
mod store_edition;
mod sync;
mod vault;
mod win_toast;

use std::time::{SystemTime, UNIX_EPOCH};

pub use accounts::DbState;
use azu_db::{Db, DbError, ExecResult, IpcError, ReadOnlyReason};
use serde::Serialize;
use serde_json::{Map, Value};
use tauri::Manager;

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The open account's database. With no account open (or a locked one) every query fails.
fn db(state: &DbState) -> Result<Db, IpcError> {
    match state.lock().as_ref() {
        Some(s) => s.db.clone().map_err(|m| IpcError {
            code: "unavailable",
            message: m,
        }),
        None => Err(IpcError {
            code: "locked",
            message: "No account is open.".into(),
        }),
    }
}

/// Runs a database call off the async runtime's workers: a call may wait up to the lock
/// timeout for another flow's transaction.
async fn blocking<T: Send + 'static>(
    state: tauri::State<'_, DbState>,
    f: impl FnOnce(Db) -> Result<T, DbError> + Send + 'static,
) -> Result<T, IpcError> {
    let db = db(&state)?;
    tauri::async_runtime::spawn_blocking(move || f(db).map_err(IpcError::from))
        .await
        .map_err(|e| IpcError {
            code: "internal",
            message: e.to_string(),
        })?
}

#[tauri::command]
async fn db_query(
    state: tauri::State<'_, DbState>,
    sql: String,
    params: Vec<Value>,
    handle: Option<u64>,
) -> Result<Vec<Map<String, Value>>, IpcError> {
    blocking(state, move |db| db.query(&sql, &params, handle)).await
}

#[tauri::command]
async fn db_exec(
    state: tauri::State<'_, DbState>,
    sql: String,
    params: Vec<Value>,
    handle: Option<u64>,
) -> Result<ExecResult, IpcError> {
    blocking(state, move |db| db.exec(&sql, &params, handle)).await
}

#[tauri::command]
async fn tx_begin(state: tauri::State<'_, DbState>) -> Result<u64, IpcError> {
    blocking(state, |db| db.tx_begin()).await
}

#[tauri::command]
async fn tx_commit(state: tauri::State<'_, DbState>, handle: u64) -> Result<(), IpcError> {
    blocking(state, move |db| db.tx_commit(handle)).await
}

#[tauri::command]
async fn tx_rollback(state: tauri::State<'_, DbState>, handle: u64) -> Result<(), IpcError> {
    blocking(state, move |db| db.tx_rollback(handle)).await
}

#[derive(Serialize)]
struct DbStatus {
    read_only: Option<ReadOnlyReason>,
}

#[tauri::command]
fn db_status(state: tauri::State<'_, DbState>) -> Result<DbStatus, IpcError> {
    let db = db(&state)?;
    Ok(DbStatus {
        read_only: db.read_only_reason().cloned(),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(windows)]
    let from_store = store_edition::family_name().is_some();
    #[cfg(windows)]
    let (context, website_identifier) = {
        let mut context = context;
        let website = context.config().identifier.clone();
        if from_store {
            context.config_mut().identifier = store_edition::IDENTIFIER.into();
        }
        (context, website)
    };
    // `azu-manager.exe mcp` is the MCP server an assistant starts (docs/AGENT_ACCESS.md). It
    // talks on stdio and returns here: no window, no WebView, no database.
    #[cfg(windows)]
    if std::env::args_os().nth(1).is_some_and(|a| a == "mcp") {
        azu_agents::stdio::run(&context.config().identifier);
        return;
    }
    // Windows starts a packaged app again when one of its reminders is clicked: show the open
    // window instead of a second one.
    #[cfg(windows)]
    let shown_again = if from_store {
        let Some(shown_again) = store_edition::first_window() else {
            return;
        };
        store_edition::bring_profiles(&website_identifier);
        Some(shown_again)
    } else {
        None
    };
    #[cfg(windows)]
    let context = {
        let mut context = context;
        let config = context.config_mut();
        for window in &mut config.app.windows {
            opening::dress(window, &config.identifier);
        }
        context
    };
    let builder = tauri::Builder::default().plugin(tauri_plugin_azu_native::init());
    // Desktop backups use the system file dialog from Rust; no dialog permission is granted
    // to the webview (capabilities list none).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_dialog::init());
    // WebView2 shows no prompt for web notifications and denies them unless the host allows
    // them; Windows reminders are web notifications. Every other permission keeps the default.
    #[cfg(desktop)]
    let builder = builder.on_permission_request(|_, kind| match kind {
        tauri::webview::PermissionKind::Notifications => tauri::webview::PermissionResponse::Allow,
        _ => tauri::webview::PermissionResponse::Default,
    });
    builder
        .setup(move |app| {
            // Scheduled toasts need a registered app user model ID (unpackaged app, §8.1).
            #[cfg(windows)]
            if !from_store && let Err(e) = win_toast::register_aumid("Questline", None) {
                eprintln!("toast registration failed: {e:?}");
            }
            #[cfg(windows)]
            if let Some(shown_again) = shown_again {
                let app = app.handle().clone();
                shown_again.each_time(move || {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.unminimize();
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                });
            }
            // No database opens here: the webview picks an account first, and the account's
            // database opens (and migrates, §5) in accounts.rs before any query can run.
            std::fs::create_dir_all(app.path().app_data_dir()?)?;
            app.manage(DbState::default());
            app.manage(accounts::RegistryLock::default());
            app.manage(sync::SyncState::default());
            app.manage(cloud::CloudState::default());
            app.manage(backup::PendingRestore::default());
            // Not fatal: the profile list itself reports a damaged registry.
            if let Err(e) = accounts::drop_half_imported(app.handle()) {
                eprintln!("a cut-off import was not removed: {}", e.message());
            }
            // Betas 17 and 18 could keep a Google sign-in here, for Questline Plus on Windows. Nothing
            // uses it any more. Not there is the usual case.
            let _ = std::fs::remove_file(app.path().app_data_dir()?.join("plus-link.sealed"));
            #[cfg(windows)]
            app.manage(agents::AgentState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db_query,
            db_exec,
            tx_begin,
            tx_commit,
            tx_rollback,
            db_status,
            accounts::accounts_state,
            accounts::account_create,
            accounts::account_open,
            accounts::account_close,
            accounts::account_update,
            accounts::account_set_password,
            accounts::account_create_recovery_key,
            accounts::account_reset_password,
            accounts::account_delete,
            sync::sync_show_code,
            sync::sync_connect,
            sync::sync_status,
            sync::sync_stop,
            sync::sync_send,
            sync::sync_recv,
            sync::sync_send_copy,
            sync::sync_receive_copy,
            sync::sync_share_link,
            sync::sync_take_link,
            sync::sync_keep_link,
            sync::sync_approve,
            cloud::cloud_status,
            cloud::cloud_connect,
            cloud::cloud_connect_project,
            cloud::cloud_send_code,
            cloud::cloud_discard_next,
            cloud::cloud_commit,
            cloud::cloud_new_sync_key,
            cloud::cloud_change_key,
            cloud::cloud_confirm_key,
            cloud::cloud_replace_exposed,
            cloud::cloud_check_key,
            cloud::cloud_dismiss_key_notice,
            cloud::cloud_setup_text,
            cloud::cloud_cancel,
            cloud::cloud_lookup,
            cloud::cloud_unlock,
            cloud::cloud_add_device_code,
            cloud::cloud_pull,
            cloud::cloud_activate,
            cloud::cloud_backup_local,
            cloud::cloud_push,
            cloud::cloud_disconnect,
            cloud::cloud_delete_data,
            files::open_link,
            #[cfg(windows)]
            opening::keep_opening,
            files::save_attachment,
            files::spike_save_document,
            files::spike_open_document,
            files::spike_pick_folder,
            files::spike_write_to_folder,
            backup::backup_export,
            backup::backup_import,
            backup::backup_unlock,
            backup::backup_pick_folder,
            backup::backup_to_folder,
            backup::backup_status,
            win_toast::win_reminders_set,
            win_toast::win_reminders_enabled,
            win_toast::win_open_notification_settings,
            #[cfg(windows)]
            agents::agent_status,
            #[cfg(windows)]
            agents::agent_set_enabled,
            #[cfg(windows)]
            agents::agent_add,
            #[cfg(windows)]
            agents::agent_set_level,
            #[cfg(windows)]
            agents::agent_revoke,
            #[cfg(windows)]
            agents::agent_save_bundle,
            #[cfg(windows)]
            agents::agent_ready,
            #[cfg(windows)]
            agents::agent_claim,
            #[cfg(windows)]
            agents::agent_finish,
        ])
        .build(context)
        .expect("error while running Questline")
        .run(|_, _event| {
            // Tauri would end the process with `exit`, which takes memory down that Android's
            // drawing threads still use: "pthread_mutex_lock called on a destroyed mutex", and now
            // and then a crash. Everything is saved by now, so stop without that.
            #[cfg(target_os = "android")]
            if let tauri::RunEvent::Exit = _event {
                // SAFETY: takes no pointers and never returns.
                unsafe { libc::_exit(0) }
            }
        });
}
