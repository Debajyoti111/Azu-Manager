//! Questline Plus on Windows (docs/PLUS.md). The phone leaves Google Play's signed receipt in
//! the app's hidden folder of one Google account; the Windows app reads it there. This sign-in
//! belongs to the device, not to a profile, and has nothing to do with online sync. What a
//! receipt is worth is decided in `packages/app-shell/src/plus-receipt.ts`.

use azu_cloud::drive::Receipt;

use super::record::{read_sealed, remove, write_sealed};
use super::*;

/// The Google account Plus goes through, sealed.
const LINK_FILE: &str = "plus-link.sealed";

#[derive(Default)]
pub struct PlusState {
    cancel: Mutex<Cancel>,
    /// One at a time: a check must not run beside a change of account.
    op: Mutex<()>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Link {
    label: String,
    user_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
}

#[derive(Serialize)]
pub struct LinkStatus {
    /// False in a build without Google sign-in.
    available: bool,
    account: Option<String>,
}

/// Untrusted text: anyone who can sign in to the account could have put it there.
#[derive(Debug, PartialEq, Serialize)]
pub struct Receipts {
    play: Option<String>,
    test: Option<String>,
}

struct LinkTokens<R: Runtime> {
    app: AppHandle<R>,
    link: Link,
    token: Mutex<Option<String>>,
}

impl<R: Runtime> TokenSource for LinkTokens<R> {
    fn token(&self, cancel: &Cancel) -> Result<String, CloudError> {
        cancel.check()?;
        let mut kept = self.token.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(t) = &*kept {
            return Ok(t.clone());
        }
        let refresh = self.link.refresh_token.as_deref();
        let t = provider::fresh_token(&self.app, &self.link.label, refresh)?;
        *kept = Some(t.clone());
        Ok(t)
    }

    fn rejected(&self, token: &str) {
        provider::forget_token(&self.app, token);
        *self.token.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
}

fn kind(test: bool) -> Receipt {
    if test { Receipt::Test } else { Receipt::Play }
}

fn read_both<T: TokenSource>(
    store: &DriveStore<T>,
    cancel: &Cancel,
) -> Result<Receipts, CloudError> {
    let read = |kind| {
        let bytes = store.receipt(kind, cancel)?;
        Ok::<_, CloudError>(bytes.and_then(|b| String::from_utf8(b).ok()))
    };
    Ok(Receipts {
        play: read(Receipt::Play)?,
        test: read(Receipt::Test)?,
    })
}

struct PlusCtx<R: Runtime> {
    app: AppHandle<R>,
    path: PathBuf,
    cancel: Cancel,
}

impl<R: Runtime> PlusCtx<R> {
    fn link(&self) -> Result<Option<Link>, CloudCmdError> {
        read_sealed(&self.path, &Sealer(&self.app))
    }

    fn store(&self, link: Link, token: Option<String>) -> DriveStore<LinkTokens<R>> {
        DriveStore::new(LinkTokens {
            app: self.app.clone(),
            link,
            token: Mutex::new(token),
        })
    }

    fn linked_store(&self) -> Result<DriveStore<LinkTokens<R>>, CloudCmdError> {
        let link = self.link()?.ok_or(CloudError::Unauthorized)?;
        Ok(self.store(link, None))
    }
}

async fn run<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    f: impl FnOnce(&PlusCtx<R>) -> Result<T, CloudCmdError> + Send + 'static,
) -> Result<T, CloudCmdError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<PlusState>();
        let cancel = state
            .cancel
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        let _op = state.op.lock().unwrap_or_else(|p| p.into_inner());
        cancel.check()?;
        let ctx = PlusCtx {
            path: app.path().app_data_dir().map_err(io)?.join(LINK_FILE),
            app: app.clone(),
            cancel,
        };
        f(&ctx).map_err(|e| e.worded("Google"))
    })
    .await
    .map_err(internal)?
}

#[tauri::command]
pub async fn plus_link_status<R: Runtime>(app: AppHandle<R>) -> Result<LinkStatus, CloudCmdError> {
    run(app, |ctx| {
        Ok(LinkStatus {
            available: provider::available(),
            // A record that can't be read any more is no sign-in; the next one replaces it.
            account: ctx.link().ok().flatten().map(|l| l.label),
        })
    })
    .await
}

/// Asks for a Google account and signs in. A phone passes its `receipt` to leave there; the PC
/// passes none and gets what is there.
#[tauri::command]
pub async fn plus_link_connect<R: Runtime>(
    app: AppHandle<R>,
    test: bool,
    receipt: Option<String>,
) -> Result<Receipts, CloudCmdError> {
    run(app, move |ctx| {
        if !provider::available() {
            return Err(CloudCmdError::new(
                "unsupported",
                "Google sign-in is not set up in this build of Questline.",
            ));
        }
        let before = ctx.link().ok().flatten();
        let (refresh_token, access) = provider::choose_and_sign_in(&ctx.app, &ctx.cancel)?;
        let who = DriveStore::new(FixedToken(access.clone())).account(&ctx.cancel)?;
        let link = Link {
            label: who.email,
            user_id: who.id,
            refresh_token,
        };
        let store = ctx.store(link.clone(), Some(access));
        if let Some(text) = &receipt {
            store.set_receipt(kind(test), Some(text.as_bytes()), &ctx.cancel)?;
            // Plus moves with the choice. Not worth failing for: the person may have removed
            // the old account from the phone.
            if let Some(old) = before.filter(|b| b.user_id != link.user_id) {
                let _ = ctx
                    .store(old, None)
                    .set_receipt(kind(test), None, &ctx.cancel);
            }
        }
        let found = read_both(&store, &ctx.cancel)?;
        ctx.cancel.check()?;
        write_sealed(&ctx.path, &link, &Sealer(&ctx.app))?;
        Ok(found)
    })
    .await
}

/// What the signed-in account holds now. Never asks the person anything.
#[tauri::command]
pub async fn plus_link_read<R: Runtime>(app: AppHandle<R>) -> Result<Receipts, CloudCmdError> {
    run(app, |ctx| Ok(read_both(&ctx.linked_store()?, &ctx.cancel)?)).await
}

/// Leaves this phone's receipt in the signed-in account, or takes it back.
#[tauri::command]
pub async fn plus_link_write<R: Runtime>(
    app: AppHandle<R>,
    test: bool,
    receipt: Option<String>,
) -> Result<(), CloudCmdError> {
    run(app, move |ctx| {
        let body = receipt.as_deref().map(str::as_bytes);
        Ok(ctx
            .linked_store()?
            .set_receipt(kind(test), body, &ctx.cancel)?)
    })
    .await
}

/// Forgets the sign-in on this device. Google's grant stays: sync may be using it.
#[tauri::command]
pub async fn plus_link_forget<R: Runtime>(app: AppHandle<R>) -> Result<(), CloudCmdError> {
    run(app, |ctx| remove(&ctx.path)).await
}

/// Stops a sign-in that waits for the person.
#[tauri::command]
pub fn plus_link_cancel(state: tauri::State<'_, PlusState>) {
    let mut cancel = state.cancel.lock().unwrap_or_else(|p| p.into_inner());
    cancel.cancel();
    *cancel = Cancel::default();
}
