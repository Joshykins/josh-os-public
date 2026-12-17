package os.josh.phone

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/**
 * Everything the app must still know after it is killed, in one small
 * SQLite file: events waiting to be sent, commands already carried out,
 * which notifications the server has heard of, and a few bookmarks.
 *
 * SQLite because a half-written file after a crash would lose events;
 * a database either has the row or it does not.
 */
class Store(context: Context) : SQLiteOpenHelper(context, "phone.db", null, 2) {

    override fun onCreate(db: SQLiteDatabase) {
        // Events waiting for the server, oldest first.
        db.execSQL("CREATE TABLE events (n INTEGER PRIMARY KEY AUTOINCREMENT, json TEXT NOT NULL)")
        // Commands seen: ok is NULL while one is still being carried out.
        db.execSQL("CREATE TABLE commands (id TEXT PRIMARY KEY, seen_at INTEGER NOT NULL, ok INTEGER, error TEXT, completed_at INTEGER, acked INTEGER NOT NULL DEFAULT 0)")
        // One row per part of a text being sent; ok is NULL until the radio answers.
        db.execSQL("CREATE TABLE sending (command TEXT NOT NULL, part INTEGER NOT NULL, ok INTEGER, error TEXT, PRIMARY KEY (command, part))")
        // Texts we sent for a command, so their copy in the SMS store is not reported as news.
        db.execSQL("CREATE TABLE own_texts (number TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL)")
        // Notification keys the server was told about; only those get a "gone" later.
        db.execSQL("CREATE TABLE shown (key TEXT PRIMARY KEY)")
        db.execSQL("CREATE TABLE notes (name TEXT PRIMARY KEY, value TEXT NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) {
        if (from < 2) db.execSQL("ALTER TABLE commands ADD COLUMN completed_at INTEGER")
    }

    // --- the queue of events ------------------------------------------------------

    fun addEvent(event: PhoneEvent) {
        writableDatabase.insert("events", null, ContentValues().apply { put("json", event.toJson().toString()) })
        // A phone that is never paired must not fill its disk: beyond this, the oldest go.
        writableDatabase.execSQL("DELETE FROM events WHERE n <= (SELECT MAX(n) FROM events) - $MAX_QUEUED")
    }

    /** Commit a page before the scanner advances its bookmark. Retrying is safe by row ID. */
    fun addHistory(events: List<PhoneEvent>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (event in events) {
                db.insertOrThrow("events", null, ContentValues().apply { put("json", event.toJson().toString()) })
            }
            check(count("SELECT COUNT(*) FROM events") <= MAX_QUEUED)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /** The oldest waiting events, at most [count] of them and about [bytes] in all, as (number, json). */
    fun oldestEvents(count: Int, bytes: Int): List<Pair<Long, String>> {
        val out = ArrayList<Pair<Long, String>>()
        var size = 0
        readableDatabase.rawQuery("SELECT n, json FROM events ORDER BY n LIMIT $count", null).use { rows ->
            while (rows.moveToNext()) {
                val json = rows.getString(1)
                // Always take at least one, or one huge event would block the queue for ever.
                if (out.isNotEmpty() && size + json.length > bytes) break
                size += json.length
                out += rows.getLong(0) to json
            }
        }
        return out
    }

    fun dropEventsUpTo(n: Long) {
        writableDatabase.delete("events", "n <= ?", arrayOf(n.toString()))
    }

    fun hasEvents(): Boolean = count("SELECT COUNT(*) FROM events") > 0

    // --- commands -------------------------------------------------------------------

    /** How a command stands: never seen, being carried out, or finished. */
    enum class Seen { NEW, BUSY, DONE }

    /** Notes that a command arrived. Says whether it is new; a finished one is queued to be answered again. */
    fun seeCommand(id: String, now: Long): Seen {
        val db = writableDatabase
        db.rawQuery("SELECT ok, seen_at FROM commands WHERE id = ?", arrayOf(id)).use { row ->
            if (!row.moveToFirst()) {
                db.insertOrThrow("commands", null, ContentValues().apply { put("id", id); put("seen_at", now) })
                return Seen.NEW
            }
            if (!row.isNull(0)) {
                db.execSQL("UPDATE commands SET acked = 0 WHERE id = ?", arrayOf(id))
                return Seen.DONE
            }
            return Seen.BUSY
        }
    }

    fun commandPending(id: String): Boolean =
        count("SELECT COUNT(*) FROM commands WHERE id = ? AND ok IS NULL", id) > 0

    fun commandSeenAt(id: String): Long = count("SELECT seen_at FROM commands WHERE id = ?", id)

    /** Writes down how a command went. The first answer stands; a second one changes nothing. */
    fun settleCommand(id: String, ok: Boolean, error: String?) {
        writableDatabase.execSQL(
            "UPDATE commands SET ok = ?, error = ?, completed_at = ?, acked = 0 WHERE id = ? AND ok IS NULL",
            arrayOf<Any?>(if (ok) 1 else 0, error?.take(500), System.currentTimeMillis(), id),
        )
    }

    data class Result(val id: String, val ok: Boolean, val error: String?, val completedAt: Long)

    /** Finished commands the server has not confirmed hearing about. */
    fun unackedResults(): List<Result> {
        val out = ArrayList<Result>()
        readableDatabase.rawQuery("SELECT id, ok, error, completed_at FROM commands WHERE ok IS NOT NULL AND acked = 0 LIMIT 200", null).use { rows ->
            while (rows.moveToNext()) out += Result(rows.getString(0), rows.getInt(1) == 1, rows.getString(2), rows.getLong(3))
        }
        return out
    }

    fun markAcked(ids: List<String>) {
        for (id in ids) writableDatabase.execSQL("UPDATE commands SET acked = 1 WHERE id = ?", arrayOf(id))
    }

    /** Keep results until acknowledged, even after a long outage. */
    fun forgetOld(now: Long) {
        val db = writableDatabase
        db.delete("commands", "acked = 1 AND seen_at < ?", arrayOf((now - 2 * DAY).toString()))
        db.execSQL("DELETE FROM sending WHERE command NOT IN (SELECT id FROM commands)")
        db.delete("own_texts", "at < ?", arrayOf((now - DAY).toString()))
    }

    // --- a text being sent ------------------------------------------------------------

    fun startSending(command: String, parts: Int) {
        for (part in 0 until parts) {
            writableDatabase.insertWithOnConflict(
                "sending", null,
                ContentValues().apply { put("command", command); put("part", part) },
                SQLiteDatabase.CONFLICT_IGNORE,
            )
        }
    }

    /**
     * Notes how one part went. Once every part has answered, gives the
     * outcome of the whole text: null error means it all went.
     */
    fun partSent(command: String, part: Int, error: String?): Pair<Boolean, String?>? {
        val db = writableDatabase
        db.execSQL("UPDATE sending SET ok = ?, error = ? WHERE command = ? AND part = ?", arrayOf<Any?>(if (error == null) 1 else 0, error, command, part))
        if (count("SELECT COUNT(*) FROM sending WHERE command = ? AND ok IS NULL", command) > 0) return null
        db.rawQuery("SELECT error FROM sending WHERE command = ? AND ok = 0 LIMIT 1", arrayOf(command)).use { row ->
            return if (row.moveToFirst()) false to row.getString(0) else true to null
        }
    }

    fun rememberOwnText(number: String, body: String, at: Long) {
        writableDatabase.insert("own_texts", null, ContentValues().apply { put("number", number); put("body", body); put("at", at) })
    }

    /** True, once, when a sent text in the SMS store is one of ours from the last few minutes. */
    fun takeOwnText(number: String, body: String, at: Long): Boolean {
        val db = writableDatabase
        db.rawQuery(
            "SELECT rowid FROM own_texts WHERE number = ? AND body = ? AND at > ? LIMIT 1",
            arrayOf(number, body, (at - OWN_TEXT_WINDOW).toString()),
        ).use { row ->
            if (!row.moveToFirst()) return false
            db.delete("own_texts", "rowid = ?", arrayOf(row.getLong(0).toString()))
            return true
        }
    }

    // --- notifications the server knows -------------------------------------------------

    fun markShown(key: String) {
        writableDatabase.insertWithOnConflict("shown", null, ContentValues().apply { put("key", key) }, SQLiteDatabase.CONFLICT_IGNORE)
    }

    /** True when the server was told about this notification; it is then forgotten. */
    fun takeShown(key: String): Boolean = writableDatabase.delete("shown", "key = ?", arrayOf(key)) > 0

    fun shownKeys(): List<String> {
        val out = ArrayList<String>()
        readableDatabase.rawQuery("SELECT key FROM shown", null).use { rows -> while (rows.moveToNext()) out += rows.getString(0) }
        return out
    }

    // --- bookmarks ------------------------------------------------------------------------

    fun note(name: String): String? =
        readableDatabase.rawQuery("SELECT value FROM notes WHERE name = ?", arrayOf(name)).use { row ->
            if (row.moveToFirst()) row.getString(0) else null
        }

    fun note(name: String, value: String) {
        writableDatabase.insertWithOnConflict(
            "notes", null,
            ContentValues().apply { put("name", name); put("value", value) },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    private fun count(sql: String, vararg args: String): Long =
        readableDatabase.rawQuery(sql, args).use { row -> if (row.moveToFirst()) row.getLong(0) else 0 }

    private companion object {
        const val DAY = 24 * 60 * 60_000L
        const val MAX_QUEUED = 20_000
        const val OWN_TEXT_WINDOW = 15 * 60_000L
    }
}
