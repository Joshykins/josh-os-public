package os.josh.phone

import android.net.Uri
import android.provider.Telephony
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/** Read one page from Android's shared SMS/MMS thread, independent of the live SMS cursor. */
class ConversationHistory(private val parts: Parts) {
    private val resolver = parts.app.contentResolver
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "josh-os-history").apply { isDaemon = true } }

    fun fetch(request: JSONObject, token: String) {
        worker.execute {
            val response = JSONObject().put("deviceId", parts.pairing.deviceId).put("id", request.getString("id"))
            try {
                check(parts.texts.allowed())
                val number = request.getString("number")
                require(Regex("""\+?[0-9]{3,20}""").matches(number))
                val before = request.getLong("before")
                check(parts.mms.savedContact(number) &&
                    parts.app.checkSelfPermission(android.Manifest.permission.READ_CONTACTS) == android.content.pm.PackageManager.PERMISSION_GRANTED)
                val (messages, more) = if (parts.google.route(number) != null)
                    parts.google.history(number, before, request.optString("beforeKey"), response)
                else page(number, before, request.optString("beforeKey"))
                response.put("more", more)
                response.put("events", messages)
                Log.i(TAG, "history: ${messages.length()} messages")
            } catch (e: Exception) {
                Log.w(TAG, "history: ${e.javaClass.simpleName}")
                response.put("failed", true)
            }
            parts.api.history(token, response)
        }
    }

    // Resolve exactly one canonical recipient. Never use getOrCreateThreadId (it writes),
    // and don't treat membership in a group conversation as a one-to-one match.
    internal fun threads(number: String): List<Long> {
        val target = parts.texts.normal(number)
        val recipients = mutableSetOf<String>()
        val addresses = Uri.parse("content://mms-sms/canonical-addresses")
        val pattern = "%" + number.takeLast(7).toList().joinToString("%")
        checkNotNull(resolver.query(addresses, arrayOf("_id", "address"), "address LIKE ?", arrayOf(pattern), null)).use { rows ->
            while (rows.moveToNext()) {
                val raw = rows.getString(1) ?: continue
                if (parts.texts.normal(raw) == target) recipients.add(rows.getString(0))
            }
        }
        if (recipients.isEmpty()) return emptyList()
        val ids = mutableListOf<Long>()
        val conversations = Telephony.Threads.CONTENT_URI.buildUpon().appendQueryParameter("simple", "true").build()
        checkNotNull(resolver.query(conversations, arrayOf("_id", "recipient_ids"), null, null, null)).use { rows ->
            while (rows.moveToNext()) if (rows.getString(1) in recipients) ids.add(rows.getLong(0))
        }
        return ids
    }

    private data class Row(val id: Long, val at: Long, val outgoing: Boolean, val mms: Boolean,
                           val body: String?, val external: Boolean)

    private fun page(number: String, before: Long, beforeKey: String): Pair<JSONArray, Boolean> {
        val ids = threads(number)
        val events = JSONArray()
        if (ids.isEmpty()) return events to false
        val threadFilter = "thread_id IN (${ids.joinToString(",")})"
        // Keep both cursors open for this page. Private and unfinished rows don't consume
        // the page size or become cursors exposed to the server.
        fun query(mms: Boolean): android.database.Cursor {
            val uri = if (mms) Telephony.Mms.CONTENT_URI else Telephony.Sms.CONTENT_URI
            val box = if (mms) "msg_box" else "type"
            val columns = arrayOf("_id", "date", box, if (mms) "sub" else "body", "creator")
            val until = if (mms) before / 1000 else before
            val where = "$threadFilter AND date <= ? AND $box IN (1,2)" +
                if (mms) " AND " + receivedOrExternal(parts.app.packageName) else ""
            return checkNotNull(resolver.query(uri, columns, where, arrayOf(until.toString()), "date DESC, _id DESC"))
        }
        fun next(rows: android.database.Cursor, mms: Boolean): Row? {
            while (rows.moveToNext()) {
                val id = rows.getLong(0)
                val at = rows.getLong(1) * if (mms) 1000L else 1L
                if (!beforeCursor(at, id, mms, before, beforeKey)) continue
                val outgoing = rows.getInt(2) == 2
                val creator = rows.getString(4)
                if (outgoing && creator == parts.app.packageName) continue
                return Row(id, at, outgoing, mms, rows.getString(3), outgoing && !creator.isNullOrEmpty())
            }
            return null
        }
        var bytes = 0
        query(false).use { sms ->
            query(true).use { mms ->
                var a = next(sms, false)
                var b = next(mms, true)
                while (a != null || b != null) {
                    val batch = mutableListOf<Row>()
                    while (batch.size < 120) {
                        val left = a
                        val right = b
                        if (right != null && (left == null || right.at >= left.at)) {
                            batch.add(right)
                            b = next(mms, true)
                        } else if (left != null) {
                            batch.add(left)
                            a = next(sms, false)
                        } else break
                    }
                    val bodies = readParts(batch.filter { it.mms }.map { it.id })
                    for (row in batch) {
                        val event = if (row.mms) {
                            MmsSync.message(row.id, number, row.at, row.outgoing, row.body, bodies[row.id].orEmpty()) ?: continue
                        } else {
                            if (row.body.isNullOrBlank() || Privacy.textIsPrivate(row.body)) continue
                            PhoneEvent(kind = PhoneEvent.TEXT, key = "sms:${row.id}", thread = number, at = row.at,
                                outgoing = row.outgoing, history = true, text = row.body, external = row.external)
                        }
                        val json = event.toJson()
                        bytes += json.toString().toByteArray().size
                        if (bytes > 1_800_000 || events.length() == 120) return events to true
                        events.put(json)
                    }
                }
            }
        }
        return events to false
    }

    internal fun readParts(idsMms: List<Long>): Map<Long, List<Pair<String, String?>>> {
        val partsByMessage = mutableMapOf<Long, MutableList<Pair<String, String?>>>()
        for (batch in idsMms.chunked(120)) {
            val where = "mid IN (${batch.joinToString(",")})"
            checkNotNull(resolver.query(Uri.parse("content://mms/part"), arrayOf("mid", "ct", "text"), where, null, "seq ASC, _id ASC")).use { rows ->
                while (rows.moveToNext()) {
                    val type = rows.getString(1) ?: continue
                    partsByMessage.getOrPut(rows.getLong(0)) { mutableListOf() }.add(type to rows.getString(2))
                }
            }
        }
        return partsByMessage
    }

    companion object {
        // Newest first, then MMS before SMS, then the larger provider ID first.
        internal fun beforeCursor(at: Long, id: Long, mms: Boolean, before: Long, key: String): Boolean {
            if (at != before) return at < before
            val boundary = key.substringAfter(':').toLongOrNull() ?: return false
            val boundaryMms = key.startsWith("mms:")
            return if (mms == boundaryMms) id < boundary else boundaryMms
        }

        internal fun mediaOffsets(parts: List<Pair<String, String?>>): List<Int> {
            val result = mutableListOf<Int>()
            var offset = 0
            for ((type, content) in parts) {
                val label = partLabel(type, content) ?: continue
                if (offset + label.length > 8000) break
                if (type.startsWith("image/") || type.startsWith("video/") || type.startsWith("audio/")) result.add(offset)
                offset += label.length + 1
            }
            return result
        }

        // Android persists our sent MMS too. Its full picture already lives on the approved reply.
        internal fun receivedOrExternal(packageName: String) =
            "m_type IN (128,132) AND (msg_box != 2 OR creator IS NULL OR creator != '$packageName')"

        internal fun partLabel(type: String, content: String?): String? = when {
            type == "text/plain" -> content?.takeIf { it.isNotBlank() }
            type == "image/gif" -> "[GIF]"
            type.startsWith("image/") -> "[Picture]"
            type.startsWith("video/") -> "[Video]"
            type.startsWith("audio/") -> "[Audio]"
            type == "application/smil" -> null
            else -> "[Attachment]"
        }

        /** Only labels travel with history. The viewer can request one part separately. */
        fun mmsBody(subject: String?, parts: List<Pair<String, String?>>): String? {
            val text = parts.mapNotNull { (type, content) -> partLabel(type, content) }.joinToString("\n")
            return text.takeIf { it.isNotBlank() && !Privacy.looksLikeLoginCode(subject, it) }
        }
    }
}
