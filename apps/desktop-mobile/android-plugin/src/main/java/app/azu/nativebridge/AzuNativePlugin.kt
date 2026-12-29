package app.azu.nativebridge

import android.Manifest
import android.accounts.Account
import android.app.Activity
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.Settings
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.core.app.NotificationManagerCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Scope
import java.io.FileNotFoundException
import java.security.MessageDigest
import org.json.JSONArray

private const val NOTIFICATIONS = "notifications"
private const val CAMERA = "camera"
private const val PREFS = "azu_native"
/** Read by MainActivity. */
private const val PREF_OPENING = "opening"
private const val PREF_FOLDER = "backup_folder_tree_uri"
private const val DRIVE_APPDATA = "https://www.googleapis.com/auth/drive.appdata"

private const val INSET_TRIES = 200
private const val INSET_RETRY_MS = 50L

/** The phone's text size, in percent, from which screens drop what they can do without. */
private const val LARGE_TEXT = 140

// Bounds on what the app may hand over; anything outside them is a bug in the caller.
private const val MAX_WINDOW = 100
private const val MAX_TITLE = 200
private const val MAX_SNOOZE_MINUTES = 24 * 60

@InvokeArg
class SecretArgs {
  var hex: String? = null
}

@InvokeArg
class DriveTokenArgs {
  var interactive: Boolean = false

  /** The address of the Google account to ask for, when the profile has one. */
  var account: String? = null
}

@InvokeArg
class ClearTokenArgs {
  var token: String? = null
}

@InvokeArg
class OpenLinkArgs {
  var url: String? = null
}

@InvokeArg
class ShareArgs {
  var text: String? = null
}

@InvokeArg
class HandwritingArgs {
  /** A BCP 47 tag, such as en-IN. */
  var language: String? = null

  /** Written lines, each its strokes, each x and y in turn. */
  var lines: List<List<List<Float>>> = emptyList()
}

@InvokeArg
class TipArgs {
  lateinit var id: String
}

@InvokeArg
class FirstUseArgs {
  var time: Long = 0
}

@InvokeArg
class BarStyleArgs {
  var dark: Boolean = true

  /** The style and theme on screen, which the next start begins with. */
  var opening: String? = null
}

@InvokeArg
class EntryArg {
  lateinit var firingKey: String
  var fireAtUtc: Long = 0
  lateinit var title: String
  lateinit var delivery: String
  var snoozeMinutes: Int = 0
  lateinit var taskId: String
}

@InvokeArg
class SetWindowArgs {
  lateinit var entries: List<EntryArg>
}

@InvokeArg
class CreateDocumentArgs {
  lateinit var name: String
  lateinit var mime: String
}

@InvokeArg
class OpenDocumentArgs {
  lateinit var mime: String
}

/**
 * Android side of Azu's native bridge (DESIGN.md §2, §8.1.1, §10). Reminder commands are
 * called from JS; the document and folder commands are called only from Rust, which receives
 * a detached file descriptor, so no content URI or fd ever reaches the web view.
 */
@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = NOTIFICATIONS),
    Permission(strings = [Manifest.permission.CAMERA], alias = CAMERA),
  ],
)
class AzuNativePlugin(private val activity: Activity) : Plugin(activity) {
  private val ctx: Context get() = activity.applicationContext
  private var insetsJs: String? = null
  private var web: WebView? = null

  override fun load(webView: WebView) {
    super.load(webView)
    web = webView
    Reminders.ensureChannels(ctx)
    exposeInsets(webView)
  }

  /**
   * Safe-area and keyboard insets as CSS variables (--azu-inset-*), because env(safe-area-*)
   * is unreliable in Android WebView and does not include the keyboard. The phone's text size goes
   * with them: it enlarges the letters without changing rem, so CSS cannot see it.
   */
  private fun exposeInsets(webView: WebView) {
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val density = view.resources.displayMetrics.density
      fun css(px: Int) = "${(px / density).toInt()}px"
      val bottom = maxOf(bars.bottom, ime.bottom)
      val textZoom = webView.settings.textZoom
      val js = "(function(d){var s=d.style;d.toggleAttribute('data-large-text',${textZoom >= LARGE_TEXT});" +
        "s.setProperty('--azu-text-scale','${textZoom / 100f}');" +
        "s.setProperty('--azu-inset-top','${css(bars.top)}');" +
        "s.setProperty('--azu-inset-right','${css(bars.right)}');" +
        "s.setProperty('--azu-inset-bottom','${css(bottom)}');" +
        "s.setProperty('--azu-inset-left','${css(bars.left)}');" +
        "s.setProperty('--azu-keyboard','${css(ime.bottom)}');})(document.documentElement);location.protocol"
      insetsJs = js
      webView.post { applyInsets(webView, js, INSET_TRIES) }
      insets
    }
    webView.post { ViewCompat.requestApplyInsets(webView) }
  }

  /**
   * On a cold start the insets arrive while the WebView still shows about:blank, and values set
   * there are lost when the app's page replaces it. Try again until the real page has them.
   */
  private fun applyInsets(webView: WebView, js: String, triesLeft: Int) {
    webView.evaluateJavascript(js) { protocol ->
      val onBlankPage = protocol == null || protocol == "null" || protocol == "\"about:\""
      // Newer insets have their own tries, so an older one must not overwrite them.
      if (onBlankPage && triesLeft > 0 && insetsJs === js) {
        webView.postDelayed({ applyInsets(webView, js, triesLeft - 1) }, INSET_RETRY_MS)
      }
    }
  }

  // ---- Reminders ----

  @Command
  fun setWindow(invoke: Invoke) {
    val args = invoke.parseArgs(SetWindowArgs::class.java)
    val window = try {
      validateWindow(args.entries)
    } catch (e: IllegalArgumentException) {
      invoke.reject(e.message, "invalid_window")
      return
    }
    try {
      Mirror.withLock {
        val now = System.currentTimeMillis()
        val state = Mirror.read(ctx)
        Mirror.write(ctx, MirrorState(Mirror.mergeWindow(state.entries, window, now), state.armed))
        Reminders.deliverDueAndRearm(ctx, now)
      }
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject("could not write the reminder window", "io", e)
    }
  }

  private fun validateWindow(entries: List<EntryArg>): List<MirrorEntry> {
    require(entries.size <= MAX_WINDOW) { "window has ${entries.size} entries, max $MAX_WINDOW" }
    val keys = HashSet<String>()
    return entries.map { e ->
      require(e.firingKey.isNotEmpty() && keys.add(e.firingKey)) { "empty or duplicate firingKey" }
      require(e.fireAtUtc > 0) { "fireAtUtc must be positive" }
      require(e.title.length in 1..MAX_TITLE) { "title length must be 1..$MAX_TITLE" }
      require(e.delivery == MirrorEntry.DELIVERY_ALARM || e.delivery == MirrorEntry.DELIVERY_NOTIFICATION) {
        "unknown delivery ${e.delivery}"
      }
      require(e.snoozeMinutes in 1..MAX_SNOOZE_MINUTES) { "snoozeMinutes out of range" }
      require(e.taskId.isNotEmpty()) { "empty taskId" }
      MirrorEntry(e.firingKey, e.fireAtUtc, e.title, e.delivery, e.snoozeMinutes, e.taskId)
    }
  }

  @Command
  fun takePendingEvents(invoke: Invoke) {
    val events = Mirror.withLock { Mirror.takeEvents(ctx) }
    invoke.resolve(JSObject().put("events", events))
  }

  @Command
  fun notificationStatus(invoke: Invoke) {
    val nm = ctx.getSystemService(NotificationManager::class.java)
    invoke.resolve(
      JSObject()
        .put("notificationsEnabled", NotificationManagerCompat.from(ctx).areNotificationsEnabled())
        .put("canScheduleExactAlarms", Reminders.canScheduleExact(ctx))
        .put("canUseFullScreenIntent", Reminders.canUseFullScreen(ctx))
        .put("alarmChannelImportance", nm.getNotificationChannel(Reminders.CHANNEL_ALARMS)?.importance ?: -1)
        .put("reminderChannelImportance", nm.getNotificationChannel(Reminders.CHANNEL_REMINDERS)?.importance ?: -1)
        .put("manufacturer", Build.MANUFACTURER)
        .put("sdkInt", Build.VERSION.SDK_INT),
    )
  }

  @Command
  fun requestNotificationPermission(invoke: Invoke) {
    // Before Android 13 notifications need no runtime permission, only the app-level switch.
    if (Build.VERSION.SDK_INT < 33 || getPermissionState(NOTIFICATIONS) == PermissionState.GRANTED) {
      resolveGranted(invoke)
    } else {
      requestPermissionForAlias(NOTIFICATIONS, invoke, "notificationPermissionResult")
    }
  }

  @PermissionCallback
  private fun notificationPermissionResult(invoke: Invoke) = resolveGranted(invoke)

  private fun resolveGranted(invoke: Invoke) =
    invoke.resolve(JSObject().put("granted", NotificationManagerCompat.from(ctx).areNotificationsEnabled()))

  @Command
  fun openExactAlarmSettings(invoke: Invoke) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return invoke.resolve()
    openSettings(invoke, Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, packageUri()))
  }

  @Command
  fun openNotificationSettings(invoke: Invoke) {
    openSettings(
      invoke,
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName),
    )
  }

  @Command
  fun openFullScreenSettings(invoke: Invoke) {
    if (Build.VERSION.SDK_INT < 34) return invoke.resolve()
    openSettings(invoke, Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, packageUri()))
  }

  @Command
  fun openAppSettings(invoke: Invoke) {
    openSettings(invoke, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri()))
  }

  /** Maker and Android version for the battery tip and the tester report (§8.1.1, §11.1). */
  @Command
  fun deviceInfo(invoke: Invoke) {
    val out = JSObject()
    out.put("maker", Build.MANUFACTURER.lowercase())
    out.put("osVersion", Build.VERSION.RELEASE)
    invoke.resolve(out)
  }

  /** The system share sheet for plain text; the user picks the target (§11.1). */
  @Command
  fun shareText(invoke: Invoke) {
    val args = invoke.parseArgs(ShareArgs::class.java)
    val text = args.text
    if (text.isNullOrEmpty() || text.length > 20_000) return invoke.reject("text must be 1..20000 characters")
    val send = Intent(Intent.ACTION_SEND).apply {
      type = "text/plain"
      putExtra(Intent.EXTRA_TEXT, text)
    }
    activity.startActivity(Intent.createChooser(send, null))
    invoke.resolve()
  }

  /**
   * Light or dark icons in the system bars. Android picks them by the phone's theme, so they
   * vanish against the app when its own theme is the other one.
   */
  @Command
  fun setBarStyle(invoke: Invoke) {
    val args = invoke.parseArgs(BarStyleArgs::class.java)
    val dark = args.dark
    args.opening?.let {
      ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(PREF_OPENING, it).apply()
    }
    activity.runOnUiThread {
      val window = activity.window
      WindowCompat.getInsetsController(window, window.decorView).apply {
        isAppearanceLightStatusBars = !dark
        isAppearanceLightNavigationBars = !dark
      }
      showPage()
    }
    invoke.resolve()
  }

  /** MainActivity keeps the page out of sight until it has been drawn once. */
  private fun showPage() {
    val view = web ?: return
    if (view.alpha == 1f) return
    view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
      override fun onComplete(requestId: Long) {
        view.alpha = 1f
      }
    })
  }

  /** Downloads what is needed to read a language by hand, unless it is there already. */
  @Command
  fun prepareHandwriting(invoke: Invoke) {
    val language = invoke.parseArgs(HandwritingArgs::class.java).language ?: "en-US"
    Handwriting.prepare(language)
      .addOnSuccessListener { invoke.resolve() }
      .addOnFailureListener { e -> invoke.reject("the handwriting model could not be downloaded", "download", e) }
  }

  /** What is written, as text. Runs on the device. */
  @Command
  fun readHandwriting(invoke: Invoke) {
    val args = invoke.parseArgs(HandwritingArgs::class.java)
    try {
      Handwriting.read(args.lines, args.language ?: "en-US")
        .addOnSuccessListener { lines -> invoke.resolve(JSObject().put("lines", JSONArray(lines))) }
        .addOnFailureListener { e -> invoke.reject("the handwriting could not be read", "unreadable", e) }
    } catch (e: IllegalArgumentException) {
      invoke.reject(e.message, "invalid")
    }
  }

  private fun packageUri(): Uri = Uri.parse("package:${ctx.packageName}")

  private fun openSettings(invoke: Invoke, intent: Intent) {
    try {
      activity.startActivity(intent)
    } catch (e: Exception) {
      // Some makers remove these screens; the app-details page always exists.
      activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri()))
    }
    invoke.resolve()
  }

  /** A web page in the browser, outside the app (called from Rust only, which checks it too). */
  @Command
  fun openLink(invoke: Invoke) {
    val uri = Uri.parse(invoke.parseArgs(OpenLinkArgs::class.java).url ?: "")
    if (uri.scheme != "https" && uri.scheme != "http") return invoke.reject("not a web address", "invalid")
    try {
      activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
      invoke.resolve()
    } catch (e: android.content.ActivityNotFoundException) {
      invoke.reject("no browser is installed", "unsupported")
    }
  }

  // ---- Tips (docs/GOOGLE_PLAY.md) ----

  private val tips by lazy { Tips(ctx) }

  @Command
  fun tipList(invoke: Invoke) = tips.list { found ->
    found.fold(
      { all -> invoke.resolve(JSObject().put("tips", JSONArray(all.map { JSObject().put("id", it.id).put("price", it.price) }))) },
      { e -> rejectTip(invoke, e) },
    )
  }

  @Command
  fun tipGive(invoke: Invoke) = tips.give(activity, invoke.parseArgs(TipArgs::class.java).id) { r ->
    r.fold({ outcome -> invoke.resolve(JSObject().put("outcome", outcome)) }, { e -> rejectTip(invoke, e) })
  }

  private fun rejectTip(invoke: Invoke, e: Throwable) =
    invoke.reject(e.message, (e as? Tips.Failure)?.code ?: "store")

  // ---- First use (Google Play build only) ----

  private val firstUse by lazy { FirstUse(ctx) }

  @Command
  fun recallFirstUse(invoke: Invoke) = firstUse.recall { r ->
    r.fold({ time -> invoke.resolve(JSObject().put("time", time)) }, { e -> invoke.reject(e.message, "blockstore") })
  }

  @Command
  fun keepFirstUse(invoke: Invoke) = firstUse.keep(invoke.parseArgs(FirstUseArgs::class.java).time) { r ->
    r.fold({ invoke.resolve() }, { e -> invoke.reject(e.message, "blockstore") })
  }

  // ---- Documents and the backup folder (called from Rust only) ----

  @Command
  fun createDocument(invoke: Invoke) {
    val args = invoke.parseArgs(CreateDocumentArgs::class.java)
    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .setType(args.mime)
      .putExtra(Intent.EXTRA_TITLE, args.name)
    startActivityForResult(invoke, intent, "createDocumentResult")
  }

  @ActivityCallback
  private fun createDocumentResult(invoke: Invoke, result: ActivityResult) =
    resolveFd(invoke, result) { uri -> openForWrite(uri) }

  @Command
  fun openDocument(invoke: Invoke) {
    val args = invoke.parseArgs(OpenDocumentArgs::class.java)
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(args.mime)
    startActivityForResult(invoke, intent, "openDocumentResult")
  }

  @ActivityCallback
  private fun openDocumentResult(invoke: Invoke, result: ActivityResult) =
    resolveFd(invoke, result) { uri -> ctx.contentResolver.openFileDescriptor(uri, "r") }

  @Command
  fun pickFolder(invoke: Invoke) {
    startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "pickFolderResult")
  }

  @ActivityCallback
  private fun pickFolderResult(invoke: Invoke, result: ActivityResult) {
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null) {
      invoke.resolve(JSObject().put("picked", false))
      return
    }
    try {
      // Persisted so automatic backups can write there after a restart without asking again.
      ctx.contentResolver.takePersistableUriPermission(
        uri,
        Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
      )
      val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      prefs.getString(PREF_FOLDER, null)?.let { old ->
        if (old != uri.toString()) {
          runCatching {
            ctx.contentResolver.releasePersistableUriPermission(
              Uri.parse(old),
              Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
          }
        }
      }
      prefs.edit().putString(PREF_FOLDER, uri.toString()).apply()
      invoke.resolve(JSObject().put("picked", true))
    } catch (e: SecurityException) {
      invoke.reject("the folder did not grant lasting access", "folder_access", e)
    }
  }

  @Command
  fun createInFolder(invoke: Invoke) {
    val args = invoke.parseArgs(CreateDocumentArgs::class.java)
    val tree = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(PREF_FOLDER, null)?.let(Uri::parse)
    if (tree == null) {
      invoke.reject("no backup folder picked", "no_folder")
      return
    }
    try {
      val parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
      val doc = DocumentsContract.createDocument(ctx.contentResolver, parent, args.mime, args.name)
        ?: throw FileNotFoundException("provider refused to create ${args.name}")
      val pfd = openForWrite(doc) ?: throw FileNotFoundException("could not open ${args.name}")
      invoke.resolve(JSObject().put("fd", pfd.detachFd()))
    } catch (e: SecurityException) {
      // The user revoked access or removed the folder: they must pick it again.
      invoke.reject("backup folder access was lost", "folder_access", e)
    } catch (e: Exception) {
      invoke.reject("could not create ${args.name}", "io", e)
    }
  }

  /** "wt" truncates; some providers support only "w", which is fine for a new document. */
  private fun openForWrite(uri: Uri): ParcelFileDescriptor? =
    try {
      ctx.contentResolver.openFileDescriptor(uri, "wt")
    } catch (e: Exception) {
      ctx.contentResolver.openFileDescriptor(uri, "w")
    }

  private fun resolveFd(invoke: Invoke, result: ActivityResult, open: (Uri) -> ParcelFileDescriptor?) {
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null) {
      invoke.resolve(JSObject().put("cancelled", true))
      return
    }
    try {
      val pfd = open(uri) ?: throw FileNotFoundException("provider returned no descriptor")
      // Ownership of the fd passes to Rust, which wraps and closes it.
      invoke.resolve(JSObject().put("fd", pfd.detachFd()))
    } catch (e: Exception) {
      invoke.reject("could not open the document", "io", e)
    }
  }

  // ---- Google Drive sync (DESIGN.md §9.3). Called from Rust only: not in the allow-list. ----

  /**
   * A short-lived access token for the app's hidden Drive folder. Interactive calls may show
   * the account picker and consent; silent ones reject with "unauthorized" instead.
   */
  @Command
  fun driveToken(invoke: Invoke) {
    val args = invoke.parseArgs(DriveTokenArgs::class.java)
    val interactive = args.interactive
    val request = AuthorizationRequest.builder()
      .setRequestedScopes(listOf(Scope(DRIVE_APPDATA)))
      .apply { args.account?.let { setAccount(Account(it, "com.google")) } }
      .build()
    Identity.getAuthorizationClient(activity)
      .authorize(request)
      .addOnSuccessListener { result ->
        val consent = result.pendingIntent
        when {
          !result.hasResolution() -> resolveToken(invoke, result)
          interactive && consent != null ->
            startIntentSenderForResult(invoke, IntentSenderRequest.Builder(consent.intentSender).build(), "driveTokenResult")
          else -> invoke.reject("sign-in is needed", "unauthorized")
        }
      }
      .addOnFailureListener { e -> rejectAuth(invoke, e, interactive) }
  }

  @ActivityCallback
  private fun driveTokenResult(invoke: Invoke, result: ActivityResult) {
    // Google also answers "cancelled" when it refuses this app, with the reason in the data.
    if (result.data == null) return invoke.reject("sign-in was closed", "closed")
    try {
      resolveToken(invoke, Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(result.data))
    } catch (e: ApiException) {
      rejectAuth(invoke, e, interactive = true)
    }
  }

  private fun resolveToken(invoke: Invoke, result: AuthorizationResult) {
    val token = result.accessToken
    // The person can leave the Drive permission unticked on the consent screen.
    if (token.isNullOrEmpty() || DRIVE_APPDATA !in result.grantedScopes) {
      invoke.reject("Drive access was not granted", "unauthorized")
    } else {
      invoke.resolve(JSObject().put("token", token))
    }
  }

  private fun rejectAuth(invoke: Invoke, e: Exception, interactive: Boolean) {
    val code = when ((e as? ApiException)?.statusCode) {
      CommonStatusCodes.NETWORK_ERROR -> "offline"
      CommonStatusCodes.TIMEOUT -> "timeout"
      CommonStatusCodes.CANCELED -> if (closedByPerson(e)) "closed" else "refused"
      CommonStatusCodes.SIGN_IN_REQUIRED, CommonStatusCodes.RESOLUTION_REQUIRED -> "unauthorized"
      // A background sync asks the person to sign in again; that attempt then says more.
      else -> if (interactive) "refused" else "unauthorized"
    }
    if (code != "refused") return invoke.reject("Google sign-in failed", code)
    val status = (e as? ApiException)?.statusCode?.toString() ?: e.javaClass.simpleName
    invoke.reject(listOfNotNull("code $status", reasonOf(e), ctx.packageName, signingSha1()).joinToString(", "), code)
  }

  /** Play services uses one status for both and tells them apart only in the text. */
  private fun closedByPerson(e: Exception): Boolean =
    reasonOf(e)?.contains("cancelled by user", ignoreCase = true) ?: true

  private fun reasonOf(e: Exception): String? = (e as? ApiException)?.status?.statusMessage?.takeIf { it.isNotBlank() }

  /**
   * The fingerprint Google checks against the OAuth clients. Google Play signs with its own key,
   * so only the installed app can say which one it is. It is public, not a secret.
   */
  private fun signingSha1(): String? = runCatching {
    val info = ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
    val cert = info.signingInfo!!.apkContentsSigners.first().toByteArray()
    "SHA-1 " + MessageDigest.getInstance("SHA-1").digest(cert).joinToString(":") { "%02X".format(it) }
  }.getOrNull()

  /** Drops a token Drive refused from Play services' cache, so the next one is new. */
  @Command
  fun driveClearToken(invoke: Invoke) {
    val token = invoke.parseArgs(ClearTokenArgs::class.java).token ?: return invoke.reject("missing token", "invalid")
    Identity.getAuthorizationClient(activity)
      .clearToken(ClearTokenRequest.builder().setToken(token).build())
      .addOnCompleteListener { invoke.resolve(JSObject()) }
  }

  // ---- Wi-Fi sync (DESIGN.md §9.3.1) ----

  /** Scans one Azu sync QR. Asks for the camera first; a refusal resolves as cancelled. */
  @Command
  fun scanQr(invoke: Invoke) {
    if (getPermissionState(CAMERA) == PermissionState.GRANTED) startScan(invoke)
    else requestPermissionForAlias(CAMERA, invoke, "cameraPermissionResult")
  }

  @PermissionCallback
  private fun cameraPermissionResult(invoke: Invoke) {
    if (getPermissionState(CAMERA) == PermissionState.GRANTED) startScan(invoke)
    else invoke.resolve(JSObject().put("cancelled", true).put("cameraDenied", true))
  }

  private fun startScan(invoke: Invoke) =
    startActivityForResult(invoke, Intent(activity, QrScanActivity::class.java), "scanQrResult")

  @ActivityCallback
  private fun scanQrResult(invoke: Invoke, result: ActivityResult) {
    val text = result.data?.getStringExtra(QrScanActivity.EXTRA_TEXT)
    if (result.resultCode != Activity.RESULT_OK || text == null) invoke.resolve(JSObject().put("cancelled", true))
    else invoke.resolve(JSObject().put("text", text))
  }

  /** Called from Rust only: not in the webview's allow-list. */
  @Command
  fun sealSecret(invoke: Invoke) = secret(invoke) { SyncSecrets.seal(it) }

  /** Called from Rust only: not in the webview's allow-list. */
  @Command
  fun openSecret(invoke: Invoke) = secret(invoke) { SyncSecrets.open(it) }

  private fun secret(invoke: Invoke, op: (ByteArray) -> ByteArray) {
    try {
      val hex = invoke.parseArgs(SecretArgs::class.java).hex ?: return invoke.reject("missing hex", "invalid")
      invoke.resolve(JSObject().put("hex", SyncSecrets.toHex(op(SyncSecrets.fromHex(hex)))))
    } catch (e: Exception) {
      invoke.reject("keystore operation failed", "keystore", e)
    }
  }
}
