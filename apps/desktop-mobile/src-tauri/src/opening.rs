//! The window is there before the page, so it needs the ground of the last style and theme.
//! The page tells it here, and the next start reads it before the window is made.

use std::path::PathBuf;

use tauri::utils::config::{Color, WindowConfig};
use tauri::{Manager, Theme};

/// The colour, then the theme if the app has one of its own: `#d5dea6 light`.
const FILE: &str = "opening-colour.txt";

fn theme(name: Option<&str>) -> Option<Theme> {
    match name {
        Some("light") => Some(Theme::Light),
        Some("dark") => Some(Theme::Dark),
        _ => None,
    }
}

/// On a first start, or when the file can't be read, the colour in tauri.conf.json stays.
pub fn dress(window: &mut WindowConfig, identifier: &str) {
    let Some(roaming) = std::env::var_os("APPDATA") else {
        return;
    };
    let file = PathBuf::from(roaming).join(identifier).join(FILE);
    let Ok(text) = std::fs::read_to_string(file) else {
        return;
    };
    let mut words = text.split_whitespace();
    if let Some(ground) = words.next().and_then(|w| w.parse::<Color>().ok()) {
        window.background_color = Some(ground);
    }
    // On a dark system the web view is almost black before its first page, whatever its colour.
    window.theme = theme(words.next());
}

#[tauri::command]
pub fn keep_opening(
    window: tauri::WebviewWindow,
    ground: String,
    theme: Option<String>,
) -> Result<(), String> {
    ground.parse::<Color>()?;
    let own = self::theme(theme.as_deref());
    // `None` gives the page the system's theme back.
    window.set_theme(own).map_err(|e| e.to_string())?;
    let name = own.map_or(String::new(), |t| format!(" {t}"));
    let folder = window.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::write(folder.join(FILE), ground + &name).map_err(|e| e.to_string())
}
