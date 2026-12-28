// Commands the webview may call on the Kotlin plugin. The document/folder commands that return
// raw file descriptors are deliberately absent: only Rust calls those (DESIGN.md §10.2).
const COMMANDS: &[&str] = &[
    "set_window",
    "take_pending_events",
    "notification_status",
    "request_notification_permission",
    "open_exact_alarm_settings",
    "open_notification_settings",
    "open_full_screen_settings",
    "open_app_settings",
    "device_info",
    "share_text",
    // Returns scanned text only; Rust parses it again before connecting.
    "scan_qr",
    "prepare_handwriting",
    "read_handwriting",
    "tip_list",
    // Opens Google Play's own payment sheet; the person pays there or not.
    "tip_give",
    "recall_first_use",
    "keep_first_use",
    "set_bar_style",
];

fn main() {
    // The Kotlin module lives at apps/desktop-mobile/android-plugin (DESIGN.md §2).
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("../../../android-plugin")
        .build();
}
