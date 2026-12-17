package os.josh.phone

import android.app.Activity
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.database.Cursor
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Optional read permission. Beeper only notifies observers of changes to /chats.
 * The regular phone connection also checks periodically after reconnect or Doze. */
class BeeperReader(private val parts: Parts) {
    private val app = parts.app
    private val resolver = app.contentResolver
    private val worker = Executors.newSingleThreadScheduledExecutor { Thread(it, "josh-os-beeper").apply { isDaemon = true } }
    private val previous = mutableMapOf<String, Pair<String, Long>>()
    private var next = 0L
    private var scheduled = false
    private var watching = false
    private val observer = object : ContentObserver(null) {
        override fun onChange(selfChange: Boolean) = refresh(true)
    }
    private fun installed() = app.packageManager.resolveContentProvider("com.beeper.api", 0)?.packageName == "com.beeper.android"
    private fun allowed() = app.checkSelfPermission(READ) == PackageManager.PERMISSION_GRANTED &&
        app.checkSelfPermission(android.Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED &&
        parts.texts.allowed() && installed()

    fun requestOnce(activity: Activity) {
        if (!installed()) return
        if (app.checkSelfPermission(READ) == PackageManager.PERMISSION_GRANTED) return refresh(true)
        val prefs = app.getSharedPreferences("beeper", 0)
        if (prefs.getBoolean("asked", false)) return
        prefs.edit().putBoolean("asked", true).apply()
        activity.requestPermissions(arrayOf(READ), REQUEST)
    }

    @Synchronized fun refresh(force: Boolean = false) {
        if (scheduled || (!force && SystemClock.elapsedRealtime() < next) || !allowed()) return
        scheduled = true
        worker.schedule({
            synchronized(this) { scheduled = false; next = SystemClock.elapsedRealtime() + 90000 }
            try { sync() } catch (e: Exception) { Log.w(TAG, "Beeper sync unavailable: ${e.javaClass.simpleName}") }
        }, 2, TimeUnit.SECONDS)
    }

    private fun Cursor.field(key: String) = getString(getColumnIndexOrThrow(key)).orEmpty()
    private fun Cursor.flag(key: String) = when (field(key).lowercase()) {
        "true", "1" -> true
        "false", "0" -> false
        else -> error("Missing flag")
    }
    private fun messages(room: String): List<BeeperMatch.Message> {
        val uri = Uri.parse("content://com.beeper.api/messages").buildUpon()
            .appendQueryParameter("roomIds", room).appendQueryParameter("limit", "150").build()
        return buildList {
            checkNotNull(resolver.query(uri, null, null, null, null)).use { c ->
                while (c.moveToNext()) {
                    check(c.field("roomId") == room)
                    val text = c.field("text_content")
                    val hidden = c.flag("isDeleted") || Privacy.textIsPrivate(text)
                    add(BeeperMatch.Message(c.field("originalId"), c.field("timestamp").toLong(),
                        c.flag("isSentByMe"), c.field("type"), if (hidden) "" else text,
                        if (hidden) "" else c.field("reactions"), hidden))
                }
            }
        }
    }
    private fun sync() {
        if (!allowed()) return
        val token = parts.pairing.token() ?: return
        fun call(op: String, args: JSONObject = JSONObject()): JSONObject {
            check(allowed() && parts.pairing.token() == token)
            return (parts.api.beeper(token, args.put("op", op)) as Api.Answer.Ok).body
        }
        if (!watching) {
            resolver.registerContentObserver(CHATS, true, observer)
            watching = true
        }
        val plan = call("plan")
        val salt = plan.getString("id")
        val targets = plan.getJSONArray("targets").let { a -> (0 until a.length()).map { a.getString(it) }.toSet() }
        val rooms = mutableMapOf<String, String>()
        val uri = CHATS.buildUpon().appendQueryParameter("protocol", "gmessages").appendQueryParameter("limit", "200").build()
        checkNotNull(resolver.query(uri, null, null, null, null)).use { c ->
            while (c.moveToNext()) {
                if (!c.flag("oneToOne") || c.field("protocol").lowercase() !in PROTOCOLS) continue
                val room = c.field("roomId")
                if (room.isBlank() || ',' in room) continue
                val contact = BeeperMatch.alias(salt, room, c.field("title"), targets) ?: continue
                rooms[room] = contact
            }
        }
        val duplicates = rooms.values.groupingBy { it }.eachCount()
        var matched = 0
        for ((room, contact) in rooms) {
            if (duplicates[contact] != 1) continue
            val chat = BeeperMatch.id(room)
            val records = messages(room)
            if (records.isEmpty()) continue
            val signature = BeeperMatch.sha(records.toString())
            val old = previous[chat]
            val now = SystemClock.elapsedRealtime()
            if (old?.first == signature && now - old.second < 180000) { matched++; continue }
            val page = call("prepare", JSONObject().put("plan", salt).put("contact", contact).put("chat", chat))
            if (page.optString("state") == "changed") return
            if (!page.has("keys")) continue
            val keys = page.getJSONArray("keys").let { a -> (0 until a.length()).map { a.getString(it) } }
            val snapshot = BeeperMatch.snapshot(records, salt, keys)
            val result = call("apply", snapshot.put("ticket", page.getString("ticket")))
            if (result.optInt("matched", 0) > 0) {
                matched++
                previous[chat] = signature to now
            }
        }
        call("status", JSONObject().put("state", if (matched > 0) "synced" else "checking"))
        Log.i(TAG, "Beeper: matched $matched conversations")
    }
    companion object {
        const val REQUEST = 57
        private const val READ = "com.beeper.android.permission.READ_PERMISSION"
        private val CHATS = Uri.parse("content://com.beeper.api/chats")
        private val PROTOCOLS = setOf("gmessages", "googlemessages", "google messages")
    }
}
