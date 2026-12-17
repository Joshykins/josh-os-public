package os.josh.phone

import android.Manifest
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Telephony
import android.util.Log
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Keep direct MMS (including shared RCS copies) current even when no desktop is open. */
class MmsSync(private val parts: Parts) {
    private val resolver = parts.app.contentResolver
    private val worker = Executors.newSingleThreadScheduledExecutor { Thread(it, "josh-os-mms").apply { isDaemon = true } }
    private val queued = AtomicBoolean()
    private val watching = AtomicBoolean()
    private val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) = schedule()
    }

    @Volatile private var saved: Set<String> = emptySet()
    @Volatile private var lastScan = 0L
    private var previousBook: Set<String>? = null
    private val unmatched = hashSetOf<Long>()
    // A provider can notify once for the text, again for the attachment. Compare
    // only filtered events and let a process restart safely replay recent rows.
    private val settling = mutableMapOf<Long, PhoneEvent>()

    fun start() {
        if (!watching.compareAndSet(false, true)) return
        // Some providers notify only the combined conversations URI.
        for (uri in listOf(Telephony.Mms.CONTENT_URI, Telephony.MmsSms.CONTENT_URI)) {
            try {
                resolver.registerContentObserver(uri, true, observer)
            } catch (_: SecurityException) {
                Log.w(TAG, "MMS observer unavailable")
            }
        }
        schedule()
    }

    fun savedContact(number: String) = number in saved

    fun contacts(numbers: Set<String>) {
        if (numbers == saved) return
        saved = numbers
        schedule()
    }

    // Use the existing bridge heartbeat to recover missed notifications without waking the phone.
    fun catchUp(reconnected: Boolean) {
        if (reconnected || SystemClock.elapsedRealtime() - lastScan >= 300_000L) schedule()
    }

    private fun schedule() {
        if (saved.isEmpty() || !queued.compareAndSet(false, true)) return
        worker.schedule({
            queued.set(false)
            try {
                scan()
            } catch (e: Exception) {
                Log.w(TAG, "MMS sync: ${e.javaClass.simpleName}")
            }
        }, 1200, TimeUnit.MILLISECONDS)
    }

    private data class Row(val id: Long, val thread: Long, val at: Long, val outgoing: Boolean)

    private fun scan() {
        lastScan = SystemClock.elapsedRealtime()
        val numbers = saved
        if (numbers.isEmpty() || parts.pairing.token() == null || !parts.texts.allowed() ||
            parts.app.checkSelfPermission(Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) return

        if (previousBook !== numbers) {
            unmatched.clear()
            settling.clear()
            previousBook = numbers
        }
        // Look at IDs first. Rows may change from draft to sent under an old ID,
        // or appear late after a backup. Keep bookmarks only for this rolling window.
        val seen = parts.store.note(BOOKMARK).orEmpty().split(',').mapNotNull { it.toLongOrNull() }.toHashSet()
        val current = mutableSetOf<Long>()
        val pending = mutableListOf<Row>()
        val since = System.currentTimeMillis() / 1000 - 30L * 86400
        val where = "date >= ? AND msg_box IN (1,2) AND " + ConversationHistory.receivedOrExternal(parts.app.packageName)
        val columns = arrayOf("_id", "thread_id", "date", "msg_box")
        checkNotNull(resolver.query(Telephony.Mms.CONTENT_URI, columns, where, arrayOf(since.toString()), "_id ASC")).use { rows ->
            while (rows.moveToNext()) {
                val id = rows.getLong(0)
                current.add(id)
                if (id !in seen && id !in unmatched) pending.add(Row(id, rows.getLong(1), rows.getLong(2) * 1000, rows.getInt(3) == 2))
            }
        }
        unmatched.retainAll(current)
        settling.keys.retainAll(current)
        if (pending.isEmpty()) {
            if (seen.retainAll(current)) parts.store.note(BOOKMARK, seen.joinToString(","))
            return
        }
        val targets = recipients(pending.mapTo(hashSetOf()) { it.thread }, numbers)
        // Revisit recent IDs while Android finishes creating the conversation.
        for (row in pending) {
            if (row.thread !in targets && row.at < System.currentTimeMillis() - 60_000) unmatched.add(row.id)
        }
        var count = 0
        for (batch in pending.filter { it.thread in targets }.chunked(120)) {
            val ids = batch.map { it.id }
            val subjects = mutableMapOf<Long, String?>()
            val filter = "_id IN (${ids.joinToString(",")})"
            checkNotNull(resolver.query(Telephony.Mms.CONTENT_URI, arrayOf("_id", "sub"), filter, null, null)).use { rows ->
                while (rows.moveToNext()) subjects[rows.getLong(0)] = rows.getString(1)
            }
            val bodies = parts.history.readParts(ids)
            val events = mutableListOf<PhoneEvent>()
            for (row in batch) {
                if (row.id !in subjects) continue
                val number = targets.getValue(row.thread)
                if (parts.google.route(number) != null) {
                    seen.add(row.id)
                    settling.remove(row.id)
                    continue
                }
                val event = message(row.id, number, row.at, row.outgoing, subjects[row.id], bodies[row.id].orEmpty())
                if (event != null) {
                    if (settling[row.id] != event) events.add(event)
                } else if (bodies[row.id].isNullOrEmpty() || System.currentTimeMillis() - row.at < 60_000) {
                    // The provider inserts the envelope before the parts.
                    continue
                }
                if (row.at <= System.currentTimeMillis() - 60_000) {
                    seen.add(row.id)
                    settling.remove(row.id)
                }
            }
            if (events.isNotEmpty()) {
                parts.store.addHistory(events)
                for (event in events) {
                    val id = event.key.substringAfter(':').toLong()
                    if (id !in seen) settling[id] = event
                }
                count += events.size
                parts.bridge.nudge()
            }
        }
        if (seen.retainAll(current) || pending.any { it.id in seen }) {
            parts.store.note(BOOKMARK, seen.joinToString(","))
        }
        if (count > 0) Log.i(TAG, "MMS sync: queued $count messages")
    }

    private fun recipients(threads: Set<Long>, numbers: Set<String>): Map<Long, String> {
        val uri = Telephony.Threads.CONTENT_URI.buildUpon().appendQueryParameter("simple", "true").build()
        val recipients = mutableMapOf<Long, Long>()
        checkNotNull(resolver.query(uri, arrayOf("_id", "recipient_ids"), null, null, null)).use { rows ->
            while (rows.moveToNext()) {
                val thread = rows.getLong(0)
                if (thread in threads) singleRecipient(rows.getString(1))?.let { recipients[thread] = it }
            }
        }
        val matched = mutableMapOf<Long, String>()
        val addresses = Uri.parse("content://mms-sms/canonical-addresses")
        for (ids in recipients.values.distinct().chunked(120)) {
            val where = "_id IN (${ids.joinToString(",")})"
            checkNotNull(resolver.query(addresses, arrayOf("_id", "address"), where, null, null)).use { rows ->
                while (rows.moveToNext()) {
                    val raw = rows.getString(1) ?: continue
                    val number = parts.texts.normal(raw)
                    if (number in numbers) matched[rows.getLong(0)] = number
                }
            }
        }
        return recipients.mapNotNull { (thread, id) -> matched[id]?.let { thread to it } }.toMap()
    }

    companion object {
        private const val BOOKMARK = "mms.parts.v2"

        // Android separates the canonical IDs of a group with spaces.
        internal fun singleRecipient(ids: String?): Long? = ids?.trim()?.toLongOrNull()?.takeIf { it > 0 }

        internal fun message(id: Long, number: String, at: Long, outgoing: Boolean, subject: String?,
                             parts: List<Pair<String, String?>>): PhoneEvent? {
            val body = ConversationHistory.mmsBody(subject, parts) ?: return null
            return PhoneEvent(kind = PhoneEvent.TEXT, key = "mms:$id", thread = number, at = at,
                outgoing = outgoing, history = true, text = body,
                mediaOffsets = ConversationHistory.mediaOffsets(parts))
        }
    }
}
