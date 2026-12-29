//! The window is there before the page, so it needs the ground of the last style and theme.
//! The page tells it their name here, and the next start reads it before the window is made.

use std::path::PathBuf;

use tauri::utils::config::{Color, WindowConfig};
use tauri::{Manager, Theme};
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
use windows::core::w;

const FILE: &str = "opening.txt";

/// --azu-surface of each style, light and dark. A test keeps them equal (tests/opening.test.ts).
/// The first is the one a new installation starts in.
const GROUNDS: [(&str, &str, &str); 5] = [
    ("handheld", "#d5dea6", "#17271c"),
    ("line", "#f6f8f4", "#0c2a2f"),
    ("paper", "#f3f7fb", "#1c1b1a"),
    ("neon", "#eff1f3", "#0b0d10"),
    ("minimal", "#f4f4f3", "#121312"),
];

/// The app's own theme in a name such as `line-dark`. `line` follows the system.
fn own_theme(name: &str) -> Option<Theme> {
    match name.split_once('-')?.1 {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    }
}

fn ground(name: &str, system: Theme) -> &'static str {
    let style = name.split('-').next().unwrap_or_default();
    let (_, light, dark) = GROUNDS
        .iter()
        .find(|(known, ..)| *known == style)
        .unwrap_or(&GROUNDS[0]);
    match own_theme(name).unwrap_or(system) {
        Theme::Dark => dark,
        _ => light,
    }
}

/// The theme Windows has for apps now. It may have changed since the app last ran.
fn system_theme() -> Theme {
    let mut light: u32 = 1;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: both pointers are to locals that outlive the call, and `size` is the size of `light`.
    let read = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut light).cast()),
            Some(&raw mut size),
        )
    };
    if read.is_ok() && light == 0 {
        Theme::Dark
    } else {
        Theme::Light
    }
}

pub fn dress(window: &mut WindowConfig, identifier: &str) {
    // Nothing kept yet, or not readable: an empty name gets the first style in the system's theme.
    let name = std::env::var_os("APPDATA")
        .map(|roaming| PathBuf::from(roaming).join(identifier).join(FILE))
        .and_then(|file| std::fs::read_to_string(file).ok())
        .unwrap_or_default();
    if let Ok(colour) = ground(&name, system_theme()).parse::<Color>() {
        window.background_color = Some(colour);
    }
    // On a dark system the web view is almost black before its first page, whatever its colour.
    window.theme = own_theme(&name);
}

#[tauri::command]
pub fn keep_opening(window: tauri::WebviewWindow, opening: String) -> Result<(), String> {
    // `None` gives the page the system's theme back.
    window
        .set_theme(own_theme(&opening))
        .map_err(|e| e.to_string())?;
    let folder = window.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::write(folder.join(FILE), opening).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_system_only_without_a_theme_of_its_own() {
        assert_eq!(ground("line", Theme::Dark), "#0c2a2f");
        assert_eq!(ground("line", Theme::Light), "#f6f8f4");
        assert_eq!(ground("line-light", Theme::Dark), "#f6f8f4");
        assert_eq!(ground("neon-dark", Theme::Light), "#0b0d10");
    }

    #[test]
    fn opens_in_the_first_style_when_the_name_makes_no_sense() {
        assert_eq!(ground("", Theme::Light), "#d5dea6");
        assert_eq!(ground("gone-sideways", Theme::Dark), "#17271c");
    }
}
