package app.azu.nativebridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/** An OS alarm for one fire minute went off: post what is due and re-arm. */
class FireReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != ACTION_FIRE) return
    runLocked("fire") { Reminders.deliverDueAndRearm(context, System.currentTimeMillis()) }
  }

  companion object {
    const val ACTION_FIRE = "app.azu.nativebridge.FIRE"
  }
}

/** Stop and Snooze, from the notification or the full-screen alarm. */
class ActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val key = intent.getStringExtra(EXTRA_FIRING_KEY) ?: return
    val id = intent.getIntExtra(EXTRA_NOTIFICATION_ID, Reminders.notificationId(key))
    val now = System.currentTimeMillis()
    when (intent.action) {
      ACTION_STOP -> runLocked("stop") { Reminders.stop(context, key, id, now) }
      ACTION_SNOOZE -> runLocked("snooze") { Reminders.snooze(context, key, id, now) }
    }
    context.sendBroadcast(Intent(AlarmActivity.ACTION_CLOSE).setPackage(context.packageName))
  }

  companion object {
    const val ACTION_STOP = "app.azu.nativebridge.STOP"
    const val ACTION_SNOOZE = "app.azu.nativebridge.SNOOZE"
    const val EXTRA_FIRING_KEY = "app.azu.nativebridge.FIRING_KEY"
    const val EXTRA_NOTIFICATION_ID = "app.azu.nativebridge.NOTIFICATION_ID"
  }
}

/**
 * Reboot, app update, clock or time-zone change, and exact-alarm access granted: re-arm the
 * window from the mirror without starting Rust/SQLite. Exported for system broadcasts, so it
 * acts only on the actions it knows and reads nothing from the intent.
 */
class RearmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action !in ACTIONS) return
    runLocked("rearm ${intent.action}") { Reminders.deliverDueAndRearm(context, System.currentTimeMillis()) }
  }

  private companion object {
    val ACTIONS = setOf(
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_MY_PACKAGE_REPLACED,
      Intent.ACTION_TIMEZONE_CHANGED,
      Intent.ACTION_TIME_CHANGED,
      "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED",
    )
  }
}

private fun runLocked(what: String, block: () -> Unit) {
  try {
    Mirror.withLock(block)
  } catch (e: Exception) {
    // A receiver that throws is killed with the process; the next app start rebuilds the window.
    Log.e("AzuReceiver", "failed: $what", e)
  }
}
