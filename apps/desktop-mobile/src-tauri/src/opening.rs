//! The window is there before the page, so it needs the ground of the last style and theme.
//! The page tells it here, and the next start reads it before the window is made.

use std::path::PathBuf;

use tauri::Manager;
use tauri::utils::config::Color;

const FILE: &str = "opening-colour.txt";

/// None on a first start, or when the file can't be read: the colour in tauri.conf.json stays.
pub fn last_ground(identifier: &str) -> Option<Color> {
    let roaming = PathBuf::from(std::env::var_os("APPDATA")?);
    let text = std::fs::read_to_string(roaming.join(identifier).join(FILE)).ok()?;
    text.parse().ok()
}

#[tauri::command]
pub fn keep_opening(app: tauri::AppHandle, ground: String) -> Result<(), String> {
    ground.parse::<Color>()?;
    let folder = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::write(folder.join(FILE), ground).map_err(|e| e.to_string())
}
