package app.azu.nativebridge

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * Channels, posting and OS alarms. Every function that touches the mirror expects to run
 * inside [Mirror.withLock].
 */
object Reminders {
  private const val TAG = "AzuReminders"

  // Channel settings are fixed once a channel exists (DESIGN.md §8.1.1). Changing any of
  // them later needs a new id (task_alarms_v2) and deleting the old channel.
  const val CHANNEL_ALARMS = "task_alarms"
  const val CHANNEL_REMINDERS = "task_reminders"

  /** A firing more than this late is reported once as missed instead of ringing now. */
  const val MISSED_AFTER_MS = 15L * 60 * 1000

  /** Alarms fire on time or late, never early; this covers clock jitter at the boundary. */
  private const val DUE_GRACE_MS = 5_000L
  private const val MINUTE_MS = 60_000L
  private const val MISSED_SUMMARY_ID = 1
  private const val ALARM_GROUP_TAG = "alarm_group"

  const val EXTRA_TASK_ID = "app.azu.nativebridge.TASK_ID"

  fun ensureChannels(ctx: Context) {
    val nm = ctx.getSystemService(NotificationManager::class.java)
    val alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
      ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
    val alarms = NotificationChannel(CHANNEL_ALARMS, "Alarms", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "Task alarms that ring until you stop or snooze them"
      setSound(
        alarmSound,
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_ALARM)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build(),
      )
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 600, 400, 600)
      setBypassDnd(false)
    }
    val reminders = NotificationChannel(CHANNEL_REMINDERS, "Reminders", NotificationManager.IMPORTANCE_DEFAULT).apply {
      description = "Task and habit reminders"
    }
    nm.createNotificationChannels(listOf(alarms, reminders))
  }

  fun canScheduleExact(ctx: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      ctx.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

  fun canUseFullScreen(ctx: Context): Boolean =
    Build.VERSION.SDK_INT < 34 ||
      ctx.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()

  /**
   * Posts every undelivered firing that is due, reports long-overdue ones once as missed,
   * records both in the pending-events file, then re-arms the rest. Called by the alarm
   * receiver, the re-arm receiver and after every window change.
   */
  fun deliverDueAndRearm(ctx: Context, nowUtc: Long) {
    ensureChannels(ctx)
    val state = Mirror.read(ctx)
    var missed = 0
    val updated = state.entries.map { e ->
      when {
        e.delivered || e.fireAtUtc > nowUtc + DUE_GRACE_MS -> e
        nowUtc - e.fireAtUtc > MISSED_AFTER_MS -> {
          missed++
          Mirror.appendEvent(ctx, Mirror.event("missed", e.firingKey, nowUtc))
          e.copy(delivered = true)
        }
        else -> {
          post(ctx, e)
          Mirror.appendEvent(ctx, Mirror.event("delivered", e.firingKey, nowUtc))
          e.copy(delivered = true)
        }
      }
    }
    if (missed > 0) postMissedSummary(ctx, missed)
    val entries = Mirror.prune(updated, nowUtc)
    val armed = arm(ctx, entries, state.armed, nowUtc)
    Mirror.write(ctx, MirrorState(entries, armed))
  }

  /** Sets one OS alarm per distinct fire minute and cancels minutes no longer needed. */
  private fun arm(ctx: Context, entries: List<MirrorEntry>, previouslyArmed: List<Long>, nowUtc: Long): List<Long> {
    val am = ctx.getSystemService(AlarmManager::class.java)
    val byMinute = entries.filter { !it.delivered }.groupBy { it.fireAtUtc / MINUTE_MS }
    for (minute in previouslyArmed) {
      if (minute !in byMinute) am.cancel(firePendingIntent(ctx, minute))
    }
    val exact = canScheduleExact(ctx)
    for ((minute, group) in byMinute) {
      val at = maxOf(group.minOf { it.fireAtUtc }, nowUtc)
      val pi = firePendingIntent(ctx, minute)
      try {
        when {
          group.any { it.isAlarm } && exact ->
            am.setAlarmClock(AlarmManager.AlarmClockInfo(at, openAppPendingIntent(ctx, null)), pi)
          exact -> am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
          else -> am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        }
      } catch (e: SecurityException) {
        // Exact access can be revoked between the check and the call.
        Log.w(TAG, "exact alarm refused, using inexact", e)
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
      }
    }
    return byMinute.keys.sorted()
  }

  @SuppressLint("MissingPermission") // checked through areNotificationsEnabled()
  private fun post(ctx: Context, e: MirrorEntry) {
    val nmc = NotificationManagerCompat.from(ctx)
    if (!nmc.areNotificationsEnabled()) return
    val id = notificationId(e.firingKey)
    val snooze = actionPendingIntent(ctx, ActionReceiver.ACTION_SNOOZE, e.firingKey, id)
    val builder = NotificationCompat.Builder(ctx, if (e.isAlarm) CHANNEL_ALARMS else CHANNEL_REMINDERS)
      .setSmallIcon(R.drawable.ic_stat_azu)
      .setContentTitle(e.title)
      .setContentText(if (e.isAlarm) "Alarm" else "Reminder")
      .setGroup(ownGroup(id))
      .setContentIntent(openAppPendingIntent(ctx, e.taskId))
      .addAction(0, "Snooze ${e.snoozeMinutes} min", snooze)
    if (e.isAlarm) {
      val stop = actionPendingIntent(ctx, ActionReceiver.ACTION_STOP, e.firingKey, id)
      builder
        .setCategory(NotificationCompat.CATEGORY_ALARM)
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setAutoCancel(false)
        .setOngoing(true)
        .setDeleteIntent(stop)
        .addAction(0, "Stop", stop)
      if (canUseFullScreen(ctx)) {
        builder.setFullScreenIntent(AlarmActivity.pendingIntent(ctx, e, id), true)
      }
    } else {
      builder.setCategory(NotificationCompat.CATEGORY_REMINDER).setAutoCancel(true)
    }
    val n = builder.build()
    // Rings until Stop or Snooze (DESIGN.md §8.1.1).
    if (e.isAlarm) {
      n.flags = n.flags or Notification.FLAG_INSISTENT
      nmc.notify(ALARM_GROUP_TAG, id, alarmGroupSummary(ctx, e, id))
    }
    nmc.notify(id, n)
  }

  /**
   * Completes the alarm's group. Without a summary Android 16 bundles the alarm after three
   * seconds and marks it silent, which closes the banner with Stop and Snooze while it still
   * rings. Android hides the summary of a group of one, and this one never alerts.
   */
  private fun alarmGroupSummary(ctx: Context, e: MirrorEntry, id: Int): Notification =
    NotificationCompat.Builder(ctx, CHANNEL_ALARMS)
      .setSmallIcon(R.drawable.ic_stat_azu)
      .setContentTitle(e.title)
      .setContentText("Alarm")
      .setGroup(ownGroup(id))
      .setGroupSummary(true)
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setContentIntent(openAppPendingIntent(ctx, e.taskId))
      .setOngoing(true)
      .build()

  /** Takes a firing's notification away, with its summary if it is an alarm. */
  private fun remove(ctx: Context, notificationId: Int) {
    val nmc = NotificationManagerCompat.from(ctx)
    nmc.cancel(notificationId)
    nmc.cancel(ALARM_GROUP_TAG, notificationId)
  }

  @SuppressLint("MissingPermission")
  private fun postMissedSummary(ctx: Context, count: Int) {
    val nmc = NotificationManagerCompat.from(ctx)
    if (!nmc.areNotificationsEnabled()) return
    val text = if (count == 1) "1 reminder was missed" else "$count reminders were missed"
    val n = NotificationCompat.Builder(ctx, CHANNEL_REMINDERS)
      .setSmallIcon(R.drawable.ic_stat_azu)
      .setContentTitle("Missed while your phone was off")
      .setContentText(text)
      .setGroup(ownGroup(MISSED_SUMMARY_ID))
      .setContentIntent(openAppPendingIntent(ctx, null))
      .setAutoCancel(true)
      .build()
    nmc.notify(MISSED_SUMMARY_ID, n)
  }

  /** Stop: silences the firing for good. */
  fun stop(ctx: Context, firingKey: String, notificationId: Int, nowUtc: Long) {
    remove(ctx, notificationId)
    Mirror.appendEvent(ctx, Mirror.event("dismissed", firingKey, nowUtc))
  }

  /** Snooze: the plugin re-arms the firing itself and tells the app through the events file. */
  fun snooze(ctx: Context, firingKey: String, notificationId: Int, nowUtc: Long) {
    remove(ctx, notificationId)
    val state = Mirror.read(ctx)
    val entry = state.entries.firstOrNull { it.firingKey == firingKey } ?: return
    val until = nowUtc + entry.snoozeMinutes * MINUTE_MS
    val entries = state.entries.map {
      if (it.firingKey == firingKey) it.copy(fireAtUtc = until, delivered = false, snoozed = true) else it
    }
    Mirror.appendEvent(ctx, Mirror.event("snoozed", firingKey, nowUtc).put("untilUtc", until))
    Mirror.write(ctx, MirrorState(entries, state.armed))
    deliverDueAndRearm(ctx, nowUtc)
  }

  /** Stable per firing, so a re-post replaces rather than stacks. Avoids the summary's id. */
  fun notificationId(firingKey: String): Int = firingKey.hashCode().let { if (it == MISSED_SUMMARY_ID) 2 else it }

  /**
   * Android 16 bundles an app's ungrouped notifications from the second one on, and marks the new
   * one silent before it decides whether to ring: an alarm then made no sound and opened no full
   * screen while an older reminder was unread. One with a group of its own is not silenced as it
   * arrives. Android may still bundle it three seconds later, unless the group has a summary.
   */
  private fun ownGroup(notificationId: Int): String = "reminder:$notificationId"

  // One PendingIntent per fire minute: minutes since epoch fit an Int request code until 6053.
  private fun firePendingIntent(ctx: Context, minute: Long): PendingIntent =
    PendingIntent.getBroadcast(
      ctx,
      minute.toInt(),
      Intent(ctx, FireReceiver::class.java).setAction(FireReceiver.ACTION_FIRE),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  private fun actionPendingIntent(ctx: Context, action: String, firingKey: String, id: Int): PendingIntent =
    PendingIntent.getBroadcast(
      ctx,
      id,
      Intent(ctx, ActionReceiver::class.java)
        .setAction(action)
        .putExtra(ActionReceiver.EXTRA_FIRING_KEY, firingKey)
        .putExtra(ActionReceiver.EXTRA_NOTIFICATION_ID, id),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  fun openAppPendingIntent(ctx: Context, taskId: String?): PendingIntent {
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
      ?: Intent().setPackage(ctx.packageName)
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (taskId != null) launch.putExtra(EXTRA_TASK_ID, taskId)
    return PendingIntent.getActivity(
      ctx,
      taskId?.hashCode() ?: 0,
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
