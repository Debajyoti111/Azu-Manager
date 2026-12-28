//! The Microsoft Store version (docs/MICROSOFT_STORE.md): the same program inside an MSIX
//! package. Windows keeps what a packaged app creates in AppData in a private folder, but lets
//! it change files that are already there. Sharing the website version's folder would therefore
//! split one database over two places, so the Store version uses a folder name of its own and
//! copies the website version's profiles once.

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::sync::LazyLock;

use windows::Win32::Foundation::{
    ERROR_ALREADY_EXISTS, ERROR_SUCCESS, GetLastError, HANDLE, WAIT_OBJECT_0,
};
use windows::Win32::Storage::Packaging::Appx::{
    GetCurrentPackageFamilyName, PACKAGE_FAMILY_NAME_MAX_LENGTH,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Threading::{CreateEventW, INFINITE, SetEvent, WaitForSingleObject};
use windows::Win32::UI::Shell::{
    FOLDERID_LocalAppData, FOLDERID_RoamingAppData, KF_FLAG_DEFAULT, SHGetKnownFolderPath,
};
use windows::Win32::UI::WindowsAndMessaging::{
    ASFW_ANY, AllowSetForegroundWindow, IDRETRY, MB_ICONINFORMATION, MB_ICONWARNING, MB_OK,
    MB_RETRYCANCEL, MB_SETFOREGROUND, MESSAGEBOX_RESULT, MESSAGEBOX_STYLE, MessageBoxW,
};
use windows::core::{GUID, HSTRING, PWSTR, w};

use crate::accounts::{self, CopyError};

/// Names the data folder, the assistant pipe and the event of `first_window`.
pub const IDENTIFIER: &str = "com.azublaze.questline";
/// The command Windows adds for the package (`msix/AppxManifest.xml`).
const ALIAS: &str = "questline.exe";

/// The package's family name, or None for the version from the website.
pub fn family_name() -> Option<&'static str> {
    static NAME: LazyLock<Option<String>> = LazyLock::new(|| {
        let mut buffer = [0u16; PACKAGE_FAMILY_NAME_MAX_LENGTH as usize + 1];
        let mut length = buffer.len() as u32;
        // SAFETY: the buffer is writable for the length passed.
        let result =
            unsafe { GetCurrentPackageFamilyName(&mut length, Some(PWSTR(buffer.as_mut_ptr()))) };
        // The length counts the closing NUL.
        (result == ERROR_SUCCESS)
            .then(|| String::from_utf16_lossy(&buffer[..(length as usize).saturating_sub(1)]))
    });
    NAME.as_deref()
}

fn known_folder(id: &GUID) -> windows::core::Result<PathBuf> {
    // SAFETY: the returned string is copied, then freed as documented.
    unsafe {
        let text = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None)?;
        let path = text.to_string();
        CoTaskMemFree(Some(text.0.cast()));
        Ok(PathBuf::from(path?))
    }
}

/// Hears about later starts of the app. Windows drops the event with the last program that
/// holds it, so a crash leaves nothing behind.
pub struct ShownAgain(OwnedHandle);

/// None: a window is open already, and it has been asked to come to the front.
pub fn first_window() -> Option<ShownAgain> {
    let name = HSTRING::from(format!("{IDENTIFIER}.show"));
    // SAFETY: the name is NUL-terminated and outlives the call; the new handle is owned here only.
    let (event, last) = unsafe {
        let event = CreateEventW(None, false, false, &name).expect("Windows made no event");
        let last = GetLastError();
        (OwnedHandle::from_raw_handle(event.0), last)
    };
    if last != ERROR_ALREADY_EXISTS {
        return Some(ShownAgain(event));
    }
    // SAFETY: the handle is open. Only a program just started may hand over the foreground.
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let _ = SetEvent(HANDLE(event.as_raw_handle()));
    }
    None
}

impl ShownAgain {
    pub fn each_time(self, show: impl Fn() + Send + 'static) {
        std::thread::spawn(move || {
            // SAFETY: `self` keeps the handle open for as long as the thread runs.
            while unsafe { WaitForSingleObject(HANDLE(self.0.as_raw_handle()), INFINITE) }
                == WAIT_OBJECT_0
            {
                show();
            }
        });
    }
}

/// The path other programs start Questline by. The program itself sits in a folder that other
/// programs may not start from and that is renamed by every update; this one stays.
pub fn alias_path(family: &str) -> windows::core::Result<PathBuf> {
    Ok(known_folder(&FOLDERID_LocalAppData)?
        .join(r"Microsoft\WindowsApps")
        .join(family)
        .join(ALIAS))
}

fn message(text: &str, style: MESSAGEBOX_STYLE) -> MESSAGEBOX_RESULT {
    // SAFETY: both strings are NUL-terminated and outlive the call.
    unsafe {
        MessageBoxW(
            None,
            &HSTRING::from(text),
            w!("Questline"),
            style | MB_SETFOREGROUND,
        )
    }
}

/// Brings over the website version's profiles while the Store version has none. Runs before the
/// window exists: once a profile was made here, nothing is copied any more.
pub fn bring_profiles(website_identifier: &str) {
    let Ok(roaming) = known_folder(&FOLDERID_RoamingAppData) else {
        return;
    };
    let from = roaming.join(website_identifier);
    let to = roaming.join(IDENTIFIER);
    loop {
        let problem = match accounts::copy_profiles(&from, &to) {
            Ok(false) => return,
            Ok(true) => {
                crate::win_toast::clear_website_reminders();
                message(
                    "Your profiles from the website version of Questline are here now.\n\n\
                     The website version still has its own copy, and changes no longer reach the \
                     other one. Check that everything is here, then uninstall the website \
                     version, or reminders may ring twice.\n\n\
                     Online sync and AI assistants need to be connected again.",
                    MB_OK | MB_ICONINFORMATION,
                );
                return;
            }
            Err(CopyError::InUse) => {
                "The website version of Questline is open. Close it, then choose Retry to bring \
                 your profiles here."
                    .to_string()
            }
            Err(CopyError::Failed(e)) => {
                format!("Your profiles from the website version could not be copied.\n\n{e}")
            }
        };
        let text = format!(
            "{problem}\n\nCancel starts without them. Questline asks again until you make a \
             profile here. Nothing in the website version is changed."
        );
        if message(&text, MB_RETRYCANCEL | MB_ICONWARNING) != IDRETRY {
            return;
        }
    }
}
