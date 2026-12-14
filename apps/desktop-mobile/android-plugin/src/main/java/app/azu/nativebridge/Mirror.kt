package app.azu.nativebridge

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

/**
 * One firing the plugin can post without the Rust/SQLite stack (DESIGN.md §8.1.1).
 * [delivered] and [snoozed] are plugin-side state: the app never sets them.
 */
data class MirrorEntry(
  val firingKey: String,
  val fireAtUtc: Long,
  val title: String,
  val delivery: String,
  val snoozeMinutes: Int,
  val taskId: String,
  val delivered: Boolean = false,
  val snoozed: Boolean = false,
) {
  val isAlarm: Boolean get() = delivery == DELIVERY_ALARM

  fun toJson(): JSONObject = JSONObject()
    .put("firingKey", firingKey)
    .put("fireAtUtc", fireAtUtc)
    .put("title", title)
    .put("delivery", delivery)
    .put("snoozeMinutes", snoozeMinutes)
    .put("taskId", taskId)
    .put("delivered", delivered)
    .put("snoozed", snoozed)

  companion object {
    const val DELIVERY_ALARM = "alarm"
    const val DELIVERY_NOTIFICATION = "notification"

    fun fromJson(o: JSONObject) = MirrorEntry(
      firingKey = o.getString("firingKey"),
      fireAtUtc = o.getLong("fireAtUtc"),
      title = o.getString("title"),
      delivery = o.getString("delivery"),
      snoozeMinutes = o.getInt("snoozeMinutes"),
      taskId = o.getString("taskId"),
      delivered = o.optBoolean("delivered", false),
      snoozed = o.optBoolean("snoozed", false),
    )
  }
}

/** The mirror file's whole content. [armed] lists the fire minutes that have an OS alarm set. */
data class MirrorState(val entries: List<MirrorEntry>, val armed: List<Long>)

/**
 * The JSON mirror and the pending-events file. The plugin is their only writer, and every
 * read-modify-write happens inside [withLock], which the plugin commands, the receivers and
 * the Stop/Snooze actions share. They all run in the app's one process, so a JVM lock is enough.
 */
object Mirror {
  private const val TAG = "AzuMirror"
  private const val FORMAT_VERSION = 1
  private const val MIRROR_FILE = "azu_reminder_mirror.json"
  private const val EVENTS_FILE = "azu_pending_events.jsonl"
  private val lock = Any()

  fun <T> withLock(block: () -> T): T = synchronized(lock) { block() }

  fun read(ctx: Context): MirrorState {
    val file = File(ctx.filesDir, MIRROR_FILE)
    if (!file.exists()) return MirrorState(emptyList(), emptyList())
    return try {
      val root = JSONObject(file.readText())
      val version = root.getInt("formatVersion")
      // A newer format can only come from a newer app that was then downgraded; the app
      // rewrites the window on its next start, so an empty mirror is the safe reading.
      if (version != FORMAT_VERSION) return MirrorState(emptyList(), emptyList())
      val entries = root.getJSONArray("entries").let { a -> (0 until a.length()).map { MirrorEntry.fromJson(a.getJSONObject(it)) } }
      val armed = root.optJSONArray("armed")?.let { a -> (0 until a.length()).map { a.getLong(it) } } ?: emptyList()
      MirrorState(entries, armed)
    } catch (e: Exception) {
      Log.e(TAG, "unreadable mirror, treating as empty until the app rewrites it", e)
      MirrorState(emptyList(), emptyList())
    }
  }

  /** Temporary name, fsync, then rename, so a receiver never reads half a file. */
  fun write(ctx: Context, state: MirrorState) {
    val root = JSONObject()
      .put("formatVersion", FORMAT_VERSION)
      .put("entries", JSONArray().apply { state.entries.forEach { put(it.toJson()) } })
      .put("armed", JSONArray().apply { state.armed.forEach { put(it) } })
    val target = File(ctx.filesDir, MIRROR_FILE)
    val tmp = File(ctx.filesDir, "$MIRROR_FILE.tmp")
    FileOutputStream(tmp).use { out ->
      out.write(root.toString().toByteArray(Charsets.UTF_8))
      out.fd.sync()
    }
    if (!tmp.renameTo(target)) throw IllegalStateException("could not replace $MIRROR_FILE")
  }

  fun appendEvent(ctx: Context, event: JSONObject) {
    FileOutputStream(File(ctx.filesDir, EVENTS_FILE), true).use { out ->
      out.write((event.toString() + "\n").toByteArray(Charsets.UTF_8))
      out.fd.sync()
    }
  }

  /** Reads and clears the pending events. A torn last line (crash mid-append) is skipped. */
  fun takeEvents(ctx: Context): JSONArray {
    val file = File(ctx.filesDir, EVENTS_FILE)
    val out = JSONArray()
    if (!file.exists()) return out
    file.readLines().forEach { line ->
      if (line.isBlank()) return@forEach
      try {
        out.put(JSONObject(line))
      } catch (e: Exception) {
        Log.w(TAG, "skipping a torn pending-event line")
      }
    }
    file.delete()
    return out
  }

  fun event(type: String, firingKey: String, atUtc: Long): JSONObject =
    JSONObject().put("type", type).put("firingKey", firingKey).put("atUtc", atUtc)

  /**
   * Replaces the window with the app's, keeping what only the plugin knows:
   * a snoozed firing the window does not contain yet, and the delivered flag of a firing
   * whose time did not change (so a rewrite never rings the same firing twice).
   */
  fun mergeWindow(old: List<MirrorEntry>, window: List<MirrorEntry>, nowUtc: Long): List<MirrorEntry> {
    val oldByKey = old.associateBy { it.firingKey }
    val merged = window.map { e ->
      val prev = oldByKey[e.firingKey]
      if (prev != null && prev.delivered && prev.fireAtUtc == e.fireAtUtc) e.copy(delivered = true) else e
    }
    val keys = merged.mapTo(HashSet()) { it.firingKey }
    val keptSnoozes = old.filter { it.snoozed && !it.delivered && it.fireAtUtc > nowUtc && it.firingKey !in keys }
    return merged + keptSnoozes
  }

  /** Drops firings that were delivered more than a day ago; the app's next window has the rest. */
  fun prune(entries: List<MirrorEntry>, nowUtc: Long): List<MirrorEntry> =
    entries.filter { !it.delivered || it.fireAtUtc > nowUtc - DAY_MS }

  private const val DAY_MS = 24L * 60 * 60 * 1000
}
