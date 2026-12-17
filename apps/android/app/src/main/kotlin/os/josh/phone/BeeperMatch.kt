package os.josh.phone

import java.math.BigInteger
import java.security.MessageDigest
import java.text.Normalizer
import org.json.JSONArray
import org.json.JSONObject

/** Compare only against the paired phone's already filtered records. No bodies in the result. */
internal object BeeperMatch {
    data class Message(val id: String, val at: Long, val out: Boolean, val type: String,
                       val text: String, val reactions: String, val deleted: Boolean = false)
    private val spaces = Regex("[\\s\\p{Z}\\uFEFF]+")
    private val marks = Regex("[\\u200e\\u200f\\ufe0f]")
    private val symbol = Regex("""(?:[\x{1F000}-\x{1FAFF}\u2190-\u2BFF\u00a9\u00ae\u203c\u2049\u2122\u3030\u303d\u3297\u3299]|[0-9#*]\uFE0F?\u20E3)(?:\uFE0F|\u200D|[\x{1F000}-\x{1FAFF}\u2190-\u2BFF])*""")
    fun clean(s: String) = Normalizer.normalize(s, Normalizer.Form.NFC).replace(marks, "").replace(spaces, " ").trim()
    fun sha(s: String) = BigInteger(1, MessageDigest.getInstance("SHA-256").digest(s.toByteArray())).toString(16).padStart(64, '0')
    // JSON.stringify on the desktop doesn't escape slashes.
    private fun quoted(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
    fun id(s: String) = BigInteger(sha("[" + quoted(s) + "]").take(19), 16).toString()
    fun alias(salt: String, room: String, title: String, targets: Set<String>): String? {
        val known = sha(salt + "room:" + id(room))
        if (known in targets) return known
        val raw = clean(title)
        val number = raw.replace(Regex("[() .-]"), "")
        if (number.matches(Regex("""\+?\d{7,20}"""))) {
            val key = if (number.matches(Regex("""\+?1\d{10}"""))) number.takeLast(10) else number
            return sha(salt + "tel:" + key).takeIf { it in targets }
        }
        return sha(salt + raw).takeIf { raw.isNotEmpty() && it in targets }
    }
    private fun row(m: Message, salt: String, positions: Map<String, Int>): JSONObject? {
        if (m.deleted || m.at <= 0 || m.id.isEmpty() || m.text.length >= 8000 || Privacy.textIsPrivate(m.text)) return null
        val media = when (m.type.lowercase().removePrefix("m.")) {
            "text", "message", "formatted_text" -> ""
            "image", "photo", "gif" -> "[Picture]"
            "video" -> "[Video]"
            "audio", "voice" -> "[Audio]"
            else -> return null
        }
        val body = clean(m.text)
        if ((body.isEmpty() && media.isEmpty()) || body.any { it.code < 32 }) return null
        val side = if (m.out) "out" else "in"
        val key = sha(salt + "[${m.at / 60000},\"$side\",${quoted(body)},\"$media\"]")
        val index = positions[key] ?: return null
        val row = JSONObject().put("index", index).put("id", id(m.id)).put("status", "")
        for (entry in m.reactions.split(',').filter(String::isNotEmpty)) {
            val fields = entry.split('|')
            if (fields.size != 4 || fields[1].isEmpty() || fields[0].length > 64 || !symbol.matches(fields[0])) return null
            val who = when (fields[2]) { "1" -> "mine"; "0" -> "theirs"; else -> return null }
            if (row.has(who)) return null
            row.put(who, fields[0])
        }
        return row
    }
    fun snapshot(messages: List<Message>, salt: String, keys: List<String>): JSONObject {
        val positions = keys.withIndex().associate { it.value to it.index }
        val rows = JSONArray()
        var covered: Int? = null
        for (message in messages.sortedByDescending { it.at }) {
            val row = row(message, salt, positions)
            if (row != null) rows.put(row) else if (covered == null) covered = rows.length()
        }
        return JSONObject().put("rows", rows).put("latest", true).put("complete", covered == null).apply {
            if ((covered ?: 0) > 0) put("covered", covered)
        }
    }
}
