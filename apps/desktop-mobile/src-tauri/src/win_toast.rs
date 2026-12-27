//! Windows reminders (DESIGN.md §8.1, Phase 2): the 7-day window as scheduled toasts, which
//! Windows shows at the right time even when Azu is closed. Alarms use the alarm scenario
//! (looping sound, stays on screen) with the system's own Snooze and Dismiss buttons, so no
//! COM activator or background process is needed.
//!
//! An unpackaged app may raise toasts only under an app user model ID that is registered in
//! HKCU\Software\Classes\AppUserModelId; `register_aumid` writes that key at start-up. The
//! Microsoft Store version is a package, which has an ID of its own and may use no other.

use serde::Deserialize;

// The toasts themselves exist only on Windows; CI also lints and tests this file on Linux.
#[cfg(windows)]
pub const AUMID: &str = "com.azulul.azu";
#[cfg(windows)]
const GROUP: &str = "azu";
const MAX_ENTRIES: usize = 100;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToastEntry {
    pub firing_key: String,
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fire_at_utc: i64,
    pub title: String,
    pub delivery: String,
    pub snooze_minutes: u32,
}

#[derive(Debug, serde::Serialize)]
pub struct ToastError {
    code: &'static str,
    message: String,
}

impl ToastError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        ToastError {
            code,
            message: message.into(),
        }
    }
}

/// The webview's entries are checked here, at the IPC edge (§3).
fn validate(entries: &[ToastEntry]) -> Result<(), ToastError> {
    if entries.len() > MAX_ENTRIES {
        return Err(ToastError::new("invalid_param", "too many reminders"));
    }
    for e in entries {
        let title_ok = !e.title.trim().is_empty() && e.title.chars().count() <= 200;
        let kind_ok = matches!(e.delivery.as_str(), "alarm" | "notification");
        let key_ok = !e.firing_key.is_empty() && e.firing_key.len() <= 300;
        if !(title_ok && kind_ok && key_ok && (1..=1440).contains(&e.snooze_minutes)) {
            return Err(ToastError::new("invalid_param", "bad reminder entry"));
        }
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(any(windows, test))]
/// Toast XML. The title is the only user text and is escaped; everything else is fixed.
pub fn toast_xml(e: &ToastEntry) -> String {
    let title = escape(&e.title);
    if e.delivery == "alarm" {
        let snooze = e.snooze_minutes;
        format!(
            r#"<toast scenario="alarm" launch="azu"><visual><binding template="ToastGeneric"><text>{title}</text><text>Alarm</text></binding></visual><audio src="ms-winsoundevent:Notification.Looping.Alarm" loop="true"/><actions><input id="snoozeTime" type="selection" defaultInput="{snooze}"><selection id="{snooze}" content="{snooze} minutes"/></input><action activationType="system" arguments="snooze" hint-inputId="snoozeTime" content=""/><action activationType="system" arguments="dismiss" content=""/></actions></toast>"#
        )
    } else {
        format!(
            r#"<toast launch="azu"><visual><binding template="ToastGeneric"><text>{title}</text><text>Reminder</text></binding></visual></toast>"#
        )
    }
}

#[cfg(any(windows, test))]
/// Toast tags are short (16 characters on older Windows 10), so the firing key is hashed.
pub fn tag_for(firing_key: &str) -> String {
    // FNV-1a: stable across runs and builds, which is all a tag needs.
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in firing_key.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

#[cfg(windows)]
mod imp {
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::DateTime;
    use windows::UI::Notifications::{
        NotificationSetting, ScheduledToastNotification, ToastNotificationManager, ToastNotifier,
    };
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW};
    use windows::core::{HSTRING, PCWSTR};

    use super::{AUMID, GROUP, ToastEntry, ToastError, tag_for, toast_xml};

    fn err(e: windows::core::Error) -> ToastError {
        ToastError::new("windows", e.message())
    }

    pub fn register_aumid(display_name: &str, icon: Option<&str>) -> Result<(), ToastError> {
        let key = HSTRING::from(format!("Software\\Classes\\AppUserModelId\\{AUMID}"));
        let set = |name: &str, value: &str| -> Result<(), ToastError> {
            let wide: Vec<u16> = value.encode_utf16().chain(Some(0)).collect();
            let name = HSTRING::from(name);
            // SAFETY: both strings are NUL-terminated and outlive the call.
            let status = unsafe {
                RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    PCWSTR(key.as_ptr()),
                    PCWSTR(name.as_ptr()),
                    REG_SZ.0,
                    Some(wide.as_ptr().cast()),
                    (wide.len() * 2) as u32,
                )
            };
            status.ok().map_err(err)
        };
        set("DisplayName", display_name)?;
        if let Some(icon) = icon {
            set("IconUri", icon)?;
        }
        Ok(())
    }

    fn notifier() -> Result<ToastNotifier, ToastError> {
        if crate::store_edition::family_name().is_some() {
            return ToastNotificationManager::CreateToastNotifier().map_err(err);
        }
        website_notifier()
    }

    fn website_notifier() -> Result<ToastNotifier, ToastError> {
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID)).map_err(err)
    }

    fn clear(notifier: &ToastNotifier) -> Result<(), ToastError> {
        for old in notifier.GetScheduledToastNotifications().map_err(err)? {
            notifier.RemoveFromSchedule(&old).map_err(err)?;
        }
        Ok(())
    }

    /// After its profiles moved here, the website version's waiting reminders would ring too.
    pub fn clear_website_reminders() {
        if let Err(e) = website_notifier().and_then(|n| clear(&n)) {
            eprintln!("the website version's reminders stay: {e:?}");
        }
    }

    /// Unix ms to a WinRT DateTime (100 ns ticks since 1601-01-01).
    fn to_datetime(ms: i64) -> DateTime {
        DateTime {
            UniversalTime: ms * 10_000 + 116_444_736_000_000_000,
        }
    }

    pub fn enabled() -> Result<bool, ToastError> {
        Ok(notifier()?.Setting().map_err(err)? == NotificationSetting::Enabled)
    }

    /// Replaces every scheduled toast with the given window.
    pub fn set_window(entries: &[ToastEntry], now_ms: i64) -> Result<(), ToastError> {
        let notifier = notifier()?;
        clear(&notifier)?;
        // Windows refuses times in the past; a just-missed entry is left to the next window.
        for e in entries.iter().filter(|e| e.fire_at_utc > now_ms + 1_000) {
            let doc = XmlDocument::new().map_err(err)?;
            doc.LoadXml(&HSTRING::from(toast_xml(e))).map_err(err)?;
            let toast = ScheduledToastNotification::CreateScheduledToastNotification(
                &doc,
                to_datetime(e.fire_at_utc),
            )
            .map_err(err)?;
            toast
                .SetTag(&HSTRING::from(tag_for(&e.firing_key)))
                .map_err(err)?;
            toast.SetGroup(&HSTRING::from(GROUP)).map_err(err)?;
            notifier.AddToSchedule(&toast).map_err(err)?;
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{ToastEntry, ToastError};

    pub fn enabled() -> Result<bool, ToastError> {
        Ok(false)
    }
    pub fn set_window(_: &[ToastEntry], _: i64) -> Result<(), ToastError> {
        Err(ToastError::new(
            "unsupported",
            "scheduled toasts are Windows-only",
        ))
    }
}

#[cfg(windows)]
pub use imp::{clear_website_reminders, register_aumid};

#[tauri::command]
pub async fn win_reminders_set(entries: Vec<ToastEntry>) -> Result<(), ToastError> {
    validate(&entries)?;
    tauri::async_runtime::spawn_blocking(move || imp::set_window(&entries, crate::now_ms()))
        .await
        .map_err(|e| ToastError::new("internal", e.to_string()))?
}

/// Opens the Windows notification settings page. The URI is fixed: no UI input reaches a shell.
#[tauri::command]
pub fn win_open_notification_settings() -> Result<(), ToastError> {
    #[cfg(windows)]
    std::process::Command::new("explorer.exe")
        .arg("ms-settings:notifications")
        .spawn()
        .map_err(|e| ToastError::new("windows", e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub fn win_reminders_enabled() -> Result<bool, ToastError> {
    imp::enabled()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(title: &str, delivery: &str) -> ToastEntry {
        ToastEntry {
            firing_key: "r|t:2026-12-12:09:00".into(),
            fire_at_utc: 1,
            title: title.into(),
            delivery: delivery.into(),
            snooze_minutes: 10,
        }
    }

    #[test]
    fn titles_are_escaped_and_alarms_loop() {
        let xml = toast_xml(&entry("<b>Pay & go</b>\"", "alarm"));
        assert!(xml.contains("&lt;b&gt;Pay &amp; go&lt;/b&gt;&quot;"));
        assert!(xml.contains(r#"scenario="alarm""#) && xml.contains(r#"loop="true""#));
        assert!(!toast_xml(&entry("x", "notification")).contains("scenario"));
    }

    /// Real scheduled toasts, 30 s out; run by hand: `cargo test --lib live_toast -- --ignored`.
    #[cfg(windows)]
    #[test]
    #[ignore = "shows real Windows toasts"]
    fn live_toast() {
        register_aumid("Questline", None).unwrap();
        let now = crate::now_ms();
        let mut alarm = entry("Smoke test alarm", "alarm");
        alarm.fire_at_utc = now + 30_000;
        let mut note = entry("Smoke test reminder", "notification");
        note.firing_key = "r|smoke".into();
        note.fire_at_utc = now + 20_000;
        imp::set_window(&[alarm, note], now).unwrap();
    }

    #[test]
    fn entries_are_validated() {
        assert!(validate(&[entry("ok", "alarm")]).is_ok());
        assert!(validate(&[entry("", "alarm")]).is_err());
        assert!(validate(&[entry("ok", "siren")]).is_err());
        assert_eq!(tag_for("a").len(), 16);
        assert_ne!(tag_for("a"), tag_for("b"));
    }
}
