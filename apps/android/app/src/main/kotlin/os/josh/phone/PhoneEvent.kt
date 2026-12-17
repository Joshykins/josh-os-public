package os.josh.phone

import org.json.JSONObject

/**
 * One thing the phone reports: a notification, a text, or "that
 * notification is gone". The fields and their names are the ones in
 * docs/phone.md; anything left null is simply not sent.
 */
data class PhoneEvent(
    val kind: String,
    val key: String,
    val at: Long,
    val app: String? = null,
    val appName: String? = null,
    val sender: String? = null,
    val thread: String? = null,
    val title: String? = null,
    val text: String? = null,
    val canReply: Boolean = false,
    /** "out" for a text the user sent; everything else is "in", the server's default. */
    val outgoing: Boolean = false,
    val removed: Boolean = false,
    val history: Boolean = false,
    val mediaOffsets: List<Int>? = null,
    val external: Boolean = false,
    val transport: String? = null,
    val receipt: String? = null,
    val badges: JSONObject? = null,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("kind", kind)
        put("key", key.take(MAX_KEY))
        put("at", at)
        app?.let { put("app", it) }
        appName?.let { put("appName", it) }
        sender?.let { put("sender", it) }
        thread?.let { put("thread", it) }
        // The server cuts long strings anyway; cutting here keeps batches small.
        title?.let { put("title", it.take(MAX_TITLE)) }
        text?.let { put("text", it.take(MAX_TEXT)) }
        if (canReply) put("canReply", true)
        if (outgoing) put("direction", "out")
        if (removed) put("removed", true)
        badges?.let { put("badges", it) }
        receipt?.let { put("receipt", it) }
        transport?.let { put("transport", it) }
        if (history) put("history", true)
        mediaOffsets?.let { put("mediaOffsets", org.json.JSONArray(it)) }
        if (external) put("external", true)
    }

    companion object {
        const val NOTIFICATION = "notification"
        const val TEXT = "text"
        private const val MAX_KEY = 512
        private const val MAX_TITLE = 500
        private const val MAX_TEXT = 8000

        /** "That notification left the shade." */
        fun removed(key: String, at: Long) = PhoneEvent(kind = NOTIFICATION, key = key, at = at, removed = true)
    }
}
