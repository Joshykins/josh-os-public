package os.josh.phone

import android.Manifest
import android.content.Context
import android.os.ParcelFileDescriptor
import android.content.pm.PackageManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal object MessagesNative {
    init { System.loadLibrary("messages") }
    external fun call(input: ByteArray): ByteArray
}

/** One local connection, serialized with pairing, selection changes, reads and sends.
 * No WebView bridge. Only opaque route IDs and filtered PhoneEvents go to the server. */
class GoogleMessages(private val parts: Parts) {
    private val prefs = parts.app.getSharedPreferences("google-messages", Context.MODE_PRIVATE)
    private val worker = Executors.newSingleThreadScheduledExecutor()
    private var session: String? = null
    private var sentTyping = false
    private var nextDiscovery = 0L
    private val candidates = ArrayDeque<Choice>()
    private val catchUp = mutableSetOf<String>()
    private val sweep = linkedSetOf<String>()
    private var nextSweep = 0L
    @Volatile private var retryAfter = 0L
    @Volatile private var routes = JSONObject(prefs.getString("routes", "{}")!!)
    @Volatile var status = if (paired()) "Linked" else "Not linked"
        private set

    fun hosted() = prefs.contains("bridge")
    fun paired() = hosted() || prefs.contains("session")
    fun available() = hosted() || BuildConfig.GOOGLE_MESSAGES

    @Synchronized fun link(address: String, input: String): String {
        check(!paired() && parts.pairing.token() != null)
        val (client, code) = try {
            HostedMessages.new(address) to HostedMessages.code(input)
        } catch (_: Exception) { return "Enter the HTTPS address and the 16-character Josh OS code." }
        val encrypted = client.locked()
        val response = client.call("pair", JSONObject().put("code", code))
        return when (response.getString("state")) {
            "paired" -> {
                check(prefs.edit().putString("bridge", encrypted).putBoolean("auto", true).commit())
                status = "Linked"
                retryAfter = 0L
                nextDiscovery = 0L
                "Bridge linked. Checking saved RCS contacts…"
            }
            "denied" -> "Invalid or expired code. Request a new code on your bridge."
            "login" -> "Check the bridge’s Google Messages account and existing device link."
            else -> "Couldn’t reach the bridge. Check the HTTPS address."
        }
    }

    private fun remote() = HostedMessages.open(checkNotNull(prefs.getString("bridge", null)))

    fun route(number: String): String? = routes.optJSONObject(number)?.getString("route")
    private fun allowed(number: String) = parts.pairing.token() != null && parts.texts.allowed() && parts.mms.savedContact(number) &&
        parts.app.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED

    init {
        worker.scheduleWithFixedDelay({
            if (available() && paired() && (routes.length() > 0 || automatic()) && parts.pairing.token() != null && System.currentTimeMillis() >= retryAfter) {
                try { sync() } catch (_: Exception) {
                    status = "Sync paused. Check the connection on your phone."
                    retryAfter = System.currentTimeMillis() + 60_000
                    nextSweep = 0
                }
            }
        }, 5, 4, TimeUnit.SECONDS)
    }

    private fun call(op: String, args: JSONObject = JSONObject()): JSONObject {
        if (hosted()) return remote().call(op, args)
        check(BuildConfig.GOOGLE_MESSAGES)
        if (op != "close") {
            val saved = session ?: checkNotNull(Vault.open(checkNotNull(prefs.getString("session", null))))
            args.put("session", saved)
        }
        val input = args.put("op", op).toString().toByteArray()
        val result = JSONObject(MessagesNative.call(input).toString(Charsets.UTF_8))
        result.optString("session").takeIf { it.isNotEmpty() }?.let {
            if (it != session) {
                check(prefs.edit().putString("session", Vault.lock(it)).commit())
                session = it
            }
        }
        result.remove("session")
        return result
    }

    @Synchronized fun unlink(): Boolean {
        val revoked = !hosted() || runCatching { remote().call("unlink").getString("state") in listOf("off", "denied") }.getOrDefault(false)
        if (!hosted() && BuildConfig.GOOGLE_MESSAGES) call("close")
        session = null
        check(prefs.edit().clear().commit())
        routes = JSONObject()
        candidates.clear()
        catchUp.clear()
        sweep.clear()
        nextDiscovery = 0
        sentTyping = false
        status = "Not linked"
        parts.contacts.refresh(0)
        return revoked
    }

    data class Choice(val number: String, val chat: String, val name: String)
    @Synchronized fun choices(): List<Choice> {
        val result = try { call("list") } finally {
            if (routes.length() == 0 && !automatic()) call("close")
        }
        check(result.getString("state") == "ready")
        val chats = result.optJSONArray("chats") ?: JSONArray()
        val options = (0 until chats.length()).mapNotNull { i ->
            val chat = chats.getJSONObject(i)
            val n = chat.getString("number")
            if (!allowed(n)) null else Choice(n, chat.getString("id"), parts.texts.contactName(n) ?: n)
        }
        return discoverable(options, emptySet(), emptySet())
    }

    fun selected() = routes.keys().asSequence().toList()

    fun automatic() = prefs.getBoolean("auto", false)

    @Synchronized fun automatic(enabled: Boolean) {
        check(paired())
        check(prefs.edit().putBoolean("auto", enabled).commit())
        candidates.clear()
        nextDiscovery = 0
        if (!enabled && routes.length() == 0) call("close")
    }

    // One new chat per pass so importing history doesn't block outgoing commands.
    private fun discover() {
        if (!automatic() || !parts.texts.allowed()) return
        val now = System.currentTimeMillis()
        if (now >= nextDiscovery && candidates.isEmpty()) {
            nextDiscovery = now + 300_000
            candidates.addAll(discoverable(choices(), selected().toSet(), prefs.getStringSet("excluded", null).orEmpty()))
        }
        val choice = candidates.removeFirstOrNull() ?: return
        if (route(choice.number) == null && choice.number !in prefs.getStringSet("excluded", null).orEmpty() && allowed(choice.number))
            select(choice.number, choice.chat)
    }

    @Synchronized fun select(number: String, chat: String?) {
        val copy = JSONObject(routes.toString())
        if (chat == null) copy.remove(number) else {
            check(paired() && allowed(number))
            val route = JSONObject().put("chat", chat).put("route", UUID.randomUUID().toString())
                .put("since", System.currentTimeMillis())
            val page = read(number, route, 0)
            check(page.optBoolean("rcs"))
            copy.put(number, route)
            savePage(number, route, page)
        }
        val excluded = prefs.getStringSet("excluded", null).orEmpty().toMutableSet()
        if (chat == null) excluded.add(number) else excluded.remove(number)
        check(prefs.edit().putStringSet("excluded", excluded).putString("routes", copy.toString()).commit())
        routes = copy
        if (routes.length() == 0 && !automatic() && BuildConfig.GOOGLE_MESSAGES) call("close")
        retryAfter = 0
        parts.contacts.refresh(0)
    }

    // Drain local change hints. Network reads happen on changes, reconnect and a periodic catch-up.
    @Synchronized private fun sync() {
        if (!paired()) return
        if (routes.length() == 0) return discover()
        val changed = call("changes")
        val state = changed.getString("state")
        check(state == "ready" || state == "connected")
        val now = System.currentTimeMillis()
        val all = state == "connected" || now >= nextSweep
        val dirty = changed.optJSONArray("dirty") ?: JSONArray()
        val chats = (0 until dirty.length()).map { dirty.getString(it) }.toSet()
        // Typing only travels for a selected direct chat with an exact peer match.
        // Send a short-lived snapshot. Never queue it for later delivery.
        val typing = changed.optJSONObject("typing")
        val active = selected().mapNotNull { number ->
            val route = routes.getJSONObject(number)
            if (typing?.optString(route.getString("chat")) == number && allowed(number)) route.getString("route") else null
        }
        if (active.isNotEmpty() || sentTyping) {
            parts.pairing.token()?.let { parts.api.typing(it, parts.pairing.deviceId, active) }
            sentTyping = active.isNotEmpty()
        }
        // Prioritize active chats and bound each pass so a large catch-up
        // doesn't hold the connection lock across the entire address book.
        val byChat = selected().associateBy { routes.getJSONObject(it).getString("chat") }
        if (all) {
            sweep.addAll(byChat.keys)
            nextSweep = now + 300_000
        }
        catchUp.addAll(chats.filter { it in byChat })
        status = "Linked"
        for (chat in (catchUp + sweep).take(2)) {
            catchUp.remove(chat)
            sweep.remove(chat)
            val number = byChat[chat] ?: continue
            if (!allowed(number)) continue
            val route = routes.getJSONObject(number)
            try {
                savePage(number, route, read(number, route, 0))
            } catch (_: Exception) {
                status = "Some chats couldn’t refresh."
                nextSweep = minOf(nextSweep, now + 60_000)
            }
        }
        discover()
    }

    private fun request(number: String, route: JSONObject) =
        JSONObject().put("number", number).put("chat", route.getString("chat"))

    private fun read(number: String, route: JSONObject, before: Long, beforeKey: String = ""): JSONObject {
        check(allowed(number))
        val args = request(number, route)
        val bookmark = beforeKey.takeIf { it.startsWith("gm:" + route.getString("chat") + ":") }?.substringAfterLast(':')
        if (before > 0) args.put("before", before).put("anchor", bookmark)
        val result = call("page", args)
        check(result.getString("state") == "ready" && allowed(number))
        return result
    }

    private fun filtered(number: String, route: JSONObject, page: JSONObject): List<PhoneEvent> {
        val rows = page.optJSONArray("rows") ?: return emptyList()
        val chat = route.getString("chat")
        val name = parts.texts.contactName(number)
        return (0 until rows.length()).mapNotNull { i ->
            val row = rows.getJSONObject(i)
            if (row.optBoolean("out") && (parts.store.note("gm.sent.$chat." + row.getString("id")) != null ||
                (row.has("transaction") && parts.store.note("gm.tx." + row.getString("transaction")) == "sent"))) return@mapNotNull null
            val event = event(number, chat, name, row, route.getLong("since")) ?: return@mapNotNull null
            rememberMedia(route, row, event)
            event
        }.sortedWith(compareByDescending<PhoneEvent> { it.at }
            .thenByDescending { it.key.substringAfterLast(':').toBigInteger() })
    }

    // The web client can only request a label in a previously filtered message.
    // References stay encrypted here and are erased when the link is forgotten.
    private fun rememberMedia(route: JSONObject, row: JSONObject, event: PhoneEvent) {
        val list = row.getJSONArray("parts")
        var offset = 0
        for (i in 0 until list.length()) {
            val part = list.getJSONObject(i)
            val type = part.getString("type")
            val label = ConversationHistory.partLabel(type, part.optString("text")) ?: continue
            if (part.has("mediaID") && part.has("key") && type.substringBefore('/') in listOf("image", "video", "audio")) {
                val key = route.getString("route") + ".${event.key}.${event.at}.$offset"
                if (!prefs.contains(key)) prefs.edit().putString(key, Vault.lock(part.toString())).apply()
            }
            offset += label.length + 1
        }
    }

    @Synchronized fun download(job: JSONObject, file: ParcelFileDescriptor): String {
        val n = job.getString("number")
        check(allowed(n))
        val route = routes.getJSONObject(n)
        val mid = job.getString("mid")
        require(mid.startsWith("gm:" + route.getString("chat") + ":"))
        val key = route.getString("route") + ".$mid." + job.getLong("at") + "." + job.getInt("offset")
        val part = JSONObject(checkNotNull(Vault.open(checkNotNull(prefs.getString(key, null)))))
        val args = JSONObject().put("mediaID", part.getString("mediaID")).put("mediaKey", part.getString("key"))
        val response = if (hosted()) remote().call("download", args, file) else call("download", args.put("fd", file.fd))
        check(response.getString("state") == "ready" && allowed(n))
        return part.getString("type")
    }

    // Reaction commands are short-lived. Check the exact current chat before
    // dispatch. A failed response or a timeout must never trigger a retry.
    @Synchronized fun react(job: JSONObject): String {
        val number = job.getString("number")
        val route = routes.optJSONObject(number) ?: return "changed"
        if (!available() || !allowed(number) || job.getLong("expires") <= System.currentTimeMillis() ||
            route.getString("route") != job.getString("rcs") || route.getString("chat") != job.getString("chat")) return "changed"
        val args = request(number, route).put("message", job.getString("id"))
            .put("expected", job.getString("expected")).put("emoji", job.getString("emoji"))
            .put("expires", job.getLong("expires")).put("transaction", job.getString("command"))
        catchUp.add(route.getString("chat"))
        return call("react", args).getString("state")
    }

    private fun savePage(number: String, route: JSONObject, page: JSONObject) {
        val events = filtered(number, route, page)
        saveEvents(route, events)
        val visible = events.mapTo(mutableSetOf()) { it.key }
        val rows = page.optJSONArray("rows") ?: return
        val chat = route.getString("chat")
        val receipts = mutableListOf<PhoneEvent>()
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val receipt = receipt(row)
            val badges = row.optJSONObject("badges")
            if (receipt == null && badges == null) continue
            val id = row.getString("id")
            val key = "gm:$chat:$id"
            if (parts.store.note("gm.meta.$key") == stamp(receipt, badges)) continue
            // Our own echoes never enter history. The bridge flushes settled
            // commands first so the server can match their receipts by ID.
            if (key !in visible) {
                val command = parts.store.note("gm.sent.$chat.$id") ?: continue
                if (parts.store.commandPending(command)) {
                    catchUp.add(chat)
                    continue
                }
            }
            receipts += PhoneEvent(kind = "rcsUpdate", key = key, thread = number, at = row.getLong("at"),
                history = true, outgoing = row.optBoolean("out"), transport = "RCS", receipt = receipt, badges = badges)
        }
        if (receipts.isNotEmpty()) {
            parts.store.addHistory(receipts)
            for (event in receipts) parts.store.note("gm.meta." + event.key, stamp(event.receipt, event.badges))
            parts.bridge.nudge()
        }
    }

    private fun saveEvents(route: JSONObject, events: List<PhoneEvent>) {
        val key = "gm.seen." + route.getString("route")
        val seen = parts.store.note(key).orEmpty().split(",").toSet()
        val fresh = events.filter { it.key !in seen }
        if (fresh.isNotEmpty()) {
            parts.store.addHistory(fresh.reversed())
            for (event in fresh) if (event.badges != null || event.receipt != null) parts.store.note("gm.meta." + event.key, stamp(event.receipt, event.badges))
            parts.store.note(key, (events.map { it.key } + seen).distinct().take(300).joinToString(","))
            parts.bridge.nudge()
        }
    }

    @Synchronized fun history(number: String, before: Long, beforeKey: String, response: JSONObject): Pair<JSONArray, Boolean> {
        val route = routes.getJSONObject(number)
        val page = read(number, route, before, beforeKey)
        val filtered = filtered(number, route, page)
        // A simultaneous read must never mark a live arrival as history. Advance
        // past live pages even if all their rows travel via the normal event queue.
        saveEvents(route, filtered.filterNot { it.history })
        val rows = filtered.filter { it.history }
        if (rows.isEmpty() && filtered.isNotEmpty() && page.optBoolean("more")) {
            val last = filtered.last()
            response.put("cursor", JSONObject().put("at", last.at).put("key", last.key))
        }
        val events = JSONArray()
        var bytes = 0
        for (event in rows) {
            val json = event.toJson()
            bytes += json.toString().toByteArray().size
            if (bytes > 1_800_000) break
            events.put(json)
        }
        return events to (events.length() < rows.size || page.optBoolean("more"))
    }

    // The durable command ID is claimed by Commands before entering this method.
    @Synchronized fun send(command: JSONObject): String? {
        if (!available()) return "Install the Google Messages build to send RCS."
        val number = command.getString("to")
        val route = routes.optJSONObject(number)
        if (route == null || route.getString("route") != command.optString("rcs") || !allowed(number))
            return "RCS selection changed. Refresh this conversation."
        val tx = UUID.nameUUIDFromBytes(("josh-rcs:" + command.getString("id")).toByteArray()).toString()
        val args = request(number, route).put("text", command.optString("text")).put("transaction", tx)
        if (!command.isNull("image")) {
            if (command.isNull("jpeg")) return "Missing picture."
            args.put("jpeg", command.getString("jpeg"))
        }
        val result = call("send", args)
        return when (result.getString("state")) {
            "sent" -> {
                parts.store.note("gm.tx.$tx", "sent")
                val chat = route.getString("chat")
                val id = result.getString("id")
                val commandId = command.getString("id")
                parts.store.note("gm.ack.$commandId", "gm:$chat:$id")
                parts.store.note("gm.sent.$chat.$id", commandId)
                catchUp.add(chat)
                null
            }
            "unknown" -> "RCS unconfirmed. Check Google Messages before retrying."
            "changed", "unsupported" -> "RCS unavailable for this contact. No SMS was requested."
            "upload" -> "Picture upload failed."
            else -> "Google Messages couldn’t send. Check the link on your phone."
        }
    }

    companion object {
        internal fun discoverable(choices: List<Choice>, linked: Set<String>, excluded: Set<String>): List<Choice> =
            choices.groupBy { it.number }.values.mapNotNull { group ->
                group.singleOrNull()?.takeUnless { it.number in linked || it.number in excluded }
            }

        private fun stamp(receipt: String?, badges: JSONObject?) = receipt.orEmpty() + "|" + badges.toString()

        private fun receipt(row: JSONObject): String? = row.optString("receipt").takeIf {
            row.optBoolean("out") && row.optString("transport") == "RCS" && (it == "Delivered" || it == "Read")
        }

        internal fun event(number: String, chat: String, name: String?, row: JSONObject, since: Long): PhoneEvent? {
            val parts = row.getJSONArray("parts")
            val entries = (0 until parts.length()).map {
                val part = parts.getJSONObject(it)
                part.getString("type") to part.optString("text")
            }
            val body = ConversationHistory.mmsBody(row.optString("subject"), entries) ?: return null
            if (Privacy.looksLikeLoginCode(name, body)) return null
            val at = row.getLong("at")
            return PhoneEvent(kind = PhoneEvent.TEXT, key = "gm:$chat:" + row.getString("id"), thread = number,
                sender = name, at = at, outgoing = row.optBoolean("out"), history = at <= since, text = body,
                badges = row.optJSONObject("badges"), receipt = receipt(row), transport = row.getString("transport"), mediaOffsets = ConversationHistory.mediaOffsets(entries))
        }
    }
}
