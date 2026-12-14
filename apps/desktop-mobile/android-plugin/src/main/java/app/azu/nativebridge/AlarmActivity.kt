package app.azu.nativebridge

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Full-screen Stop/Snooze over the lock screen, shown only when the user granted full-screen
 * intents (DESIGN.md §8.1.1). Built in code to keep the plugin free of layout resources.
 */
class AlarmActivity : Activity() {
  private val closer = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = finish()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val key = intent.getStringExtra(ActionReceiver.EXTRA_FIRING_KEY) ?: return finish()
    val id = intent.getIntExtra(ActionReceiver.EXTRA_NOTIFICATION_ID, Reminders.notificationId(key))
    val title = intent.getStringExtra(EXTRA_TITLE) ?: "Alarm"
    val snoozeMinutes = intent.getIntExtra(EXTRA_SNOOZE_MINUTES, 10)

    val dp = { v: Int -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt() }
    fun action(label: String, action: String) = Button(this).apply {
      text = label
      minHeight = dp(56)
      setOnClickListener {
        sendBroadcast(
          Intent(this@AlarmActivity, ActionReceiver::class.java)
            .setAction(action)
            .putExtra(ActionReceiver.EXTRA_FIRING_KEY, key)
            .putExtra(ActionReceiver.EXTRA_NOTIFICATION_ID, id),
        )
        finish()
      }
    }
    setContentView(
      LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        setPadding(dp(24), dp(24), dp(24), dp(24))
        addView(TextView(this@AlarmActivity).apply {
          text = title
          textSize = 28f
          gravity = Gravity.CENTER
          setPadding(0, 0, 0, dp(32))
        })
        addView(action("Stop", ActionReceiver.ACTION_STOP))
        addView(action("Snooze $snoozeMinutes min", ActionReceiver.ACTION_SNOOZE))
      },
    )
    val filter = IntentFilter(ACTION_CLOSE)
    if (Build.VERSION.SDK_INT >= 33) {
      registerReceiver(closer, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("UnspecifiedRegisterReceiverFlag")
      registerReceiver(closer, filter)
    }
  }

  override fun onDestroy() {
    runCatching { unregisterReceiver(closer) }
    super.onDestroy()
  }

  companion object {
    const val ACTION_CLOSE = "app.azu.nativebridge.CLOSE_ALARM"
    private const val EXTRA_TITLE = "app.azu.nativebridge.TITLE"
    private const val EXTRA_SNOOZE_MINUTES = "app.azu.nativebridge.SNOOZE_MINUTES"

    fun pendingIntent(ctx: Context, e: MirrorEntry, id: Int): PendingIntent =
      PendingIntent.getActivity(
        ctx,
        id,
        Intent(ctx, AlarmActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
          .putExtra(ActionReceiver.EXTRA_FIRING_KEY, e.firingKey)
          .putExtra(ActionReceiver.EXTRA_NOTIFICATION_ID, id)
          .putExtra(EXTRA_TITLE, e.title)
          .putExtra(EXTRA_SNOOZE_MINUTES, e.snoozeMinutes),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
  }
}
