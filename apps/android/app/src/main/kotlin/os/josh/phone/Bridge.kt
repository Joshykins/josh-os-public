package os.josh.phone

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The connection to josh-os: one thread sends what the phone has seen,
 * another keeps one request open asking "anything for me?".
 *
 * Two threads because the question is held open for up to 25 seconds,
 * and a new notification must not wait behind it.
 *
 * Battery: there are no timers and no wake locks. Each thread sleeps
 * until it is told there is work ([nudge]), until the network comes back,
 * or — only after the server failed to answer — for the back-off wait.
 * It is started by the notification listener, which Android keeps alive,
 * and then runs for as long as the process does.
 */
class Bridge(private val parts: Parts) {
    private val started = AtomicBoolean(false)
    private val sendBell = Bell()
    private val askBell = Bell()

    /** Safe to call any number of times; the first call starts the threads. */
    fun start() {
        if (!started.compareAndSet(false, true)) return
        parts.contacts.refresh()
        val network = parts.app.getSystemService(ConnectivityManager::class.java)
        // The network coming back is a reason to try at once, not after the back-off.
        network?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = nudge()
        })
        Thread(::sendLoop, "josh-os-send").apply { isDaemon = true }.start()
        Thread(::askLoop, "josh-os-ask").apply { isDaemon = true }.start()
    }

    /** Something changed: an event was queued, a command finished, the page signed in. */
    fun nudge() {
        sendBell.ring()
        askBell.ring()
    }

    // --- sending --------------------------------------------------------------------

    private enum class Sent { ALL, DOWN, UNPAIRED }

    private fun sendLoop() {
        val backoff = Backoff()
        while (true) {
            when (guarded { sendAll() } ?: Sent.DOWN) {
                Sent.ALL -> {
                    backoff.reset()
                    sendBell.await()
                }
                // Nothing can be sent until the page signs in; the ask thread does the pairing and rings.
                Sent.UNPAIRED -> sendBell.await()
                Sent.DOWN -> if (online()) sendBell.await(backoff.next()) else sendBell.await()
            }
        }
    }

    /**
     * Sends every finished command's answer and every queued event,
     * oldest first. Also called by the ask thread before it asks again
     * after an outage, so the server hears what happened before it is
     * asked what to do. Hence synchronized: one sender at a time.
     */
    @Synchronized
    private fun sendAll(): Sent {
        val store = parts.store
        var batch = MAX_EVENTS
        while (true) {
            val token = parts.pairing.token() ?: return Sent.UNPAIRED
            val results = store.unackedResults()
            val events = if (results.isEmpty()) store.oldestEvents(batch, MAX_BYTES) else emptyList()
            if (results.isEmpty() && events.isEmpty()) return Sent.ALL
            if (!online()) return Sent.DOWN

            val answer = if (results.isNotEmpty()) {
                val list = JSONArray()
                for (r in results) list.put(JSONObject().put("id", r.id).put("ok", r.ok).apply {
                    if (r.ok) store.note("gm.ack." + r.id)?.let { put("googleKey", it) }
                    r.error?.let { put("error", it) }
                    if (r.completedAt > 0) put("completedAt", r.completedAt)
                })
                parts.api.ack(token, parts.pairing.deviceId, list)
            } else {
                // The queue holds each event as the JSON text it will be sent as.
                parts.api.events(token, parts.pairing.deviceId, JSONArray("[" + events.joinToString(",") { it.second } + "]"))
            }

            when (answer) {
                is Api.Answer.Ok ->
                    // A 200 settles the whole batch, rejected events included: they will never be accepted.
                    if (results.isNotEmpty()) store.markAcked(results.map { it.id }) else store.dropEventsUpTo(events.last().first)
                Api.Answer.Down -> return Sent.DOWN
                Api.Answer.Unpaired -> parts.pairing.forget(token)
                Api.Answer.TooLarge ->
                    if (events.size > 1) batch = events.size / 2 else if (events.isNotEmpty()) store.dropEventsUpTo(events.last().first)
                is Api.Answer.Refused -> {
                    // Our mistake, and the same body would be refused again: let it go rather than block the queue.
                    Log.w(TAG, "the server refused a batch: ${answer.status} ${answer.why}")
                    if (results.isNotEmpty()) store.markAcked(results.map { it.id }) else store.dropEventsUpTo(events.last().first)
                }
            }
        }
    }

    // --- asking what to do ------------------------------------------------------------

    private fun askLoop() {
        val backoff = Backoff()
        // After any trouble, what is queued goes first (docs/phone.md, "Staying connected").
        var catchUp = true
        var smsCheck = 0L
        while (true) {
            val waitFor = guarded {
                val token = parts.pairing.token()
                when {
                    token == null -> when (parts.pairing.pair()) {
                        Pairing.Outcome.PAIRED -> {
                            parts.texts.scanSoon()
                            parts.contacts.refresh()
                            sendBell.ring()
                            NOW
                        }
                        // Wait for the page to sign in; MainActivity nudges when it may have.
                        Pairing.Outcome.SIGNED_OUT -> UNTIL_NUDGED
                        Pairing.Outcome.DOWN -> backoff.next()
                    }
                    !online() -> UNTIL_NUDGED
                    catchUp && sendAll() == Sent.DOWN -> backoff.next()
                    else -> when (val answer = parts.api.commands(token, parts.pairing.deviceId, WAIT_SECONDS)) {
                        is Api.Answer.Ok -> {
                            backoff.reset()
                            val elapsed = android.os.SystemClock.elapsedRealtime()
                            if (catchUp || elapsed >= smsCheck) {
                                parts.texts.scanSoon()
                                smsCheck = elapsed + 300_000L
                            }
                            parts.mms.catchUp(catchUp)
                            parts.beeper.refresh(catchUp)
                            parts.updates.checkSoon()
                            catchUp = false
                            answer.body.optJSONObject("reaction")?.let { job ->
                                val state = runCatching { parts.google.react(job) }.getOrDefault("unknown")
                                parts.api.reaction(token, parts.pairing.deviceId, job.getString("command"), state)
                            }
                            carryOut(answer.body.optJSONArray("commands"))
                            answer.body.optJSONObject("media")?.let { parts.media.fetch(it, token) }
                            answer.body.optJSONObject("history")?.let { parts.history.fetch(it, token) }
                            NOW
                        }
                        Api.Answer.Unpaired -> {
                            parts.pairing.forget(token)
                            NOW
                        }
                        Api.Answer.Down -> {
                            catchUp = true
                            backoff.next()
                        }
                        // A bug on our side. Asking in a tight loop would not fix it.
                        else -> 60_000L
                    }
                }
            } ?: backoff.next()

            when (waitFor) {
                NOW -> Unit
                UNTIL_NUDGED -> askBell.await()
                else -> askBell.await(waitFor)
            }
        }
    }

    private fun carryOut(commands: JSONArray?) {
        if (commands == null || commands.length() == 0) return
        for (i in 0 until commands.length()) {
            val command = commands.optJSONObject(i) ?: continue
            parts.commands.handle(command)
        }
        parts.store.forgetOld(System.currentTimeMillis())
        // Whatever finished on the spot is answered straight away.
        sendBell.ring()
    }

    // --- helpers ----------------------------------------------------------------------

    private fun online(): Boolean {
        val manager = parts.app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
        val caps = manager.getNetworkCapabilities(manager.activeNetwork ?: return false) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    /** These threads must outlive any one bad pass: a surprise is logged and treated as "try later". */
    private fun <T> guarded(work: () -> T): T? = try {
        work()
    } catch (e: Exception) {
        Log.e(TAG, "bridge: ${e.javaClass.simpleName}")
        null
    }

    /** Lets a thread sleep until it is rung, with no polling. A ring that comes early is kept. */
    private class Bell {
        private var rung = false

        @Synchronized
        fun ring() {
            rung = true
            (this as Object).notifyAll()
        }

        /** Returns when rung, or after [millis] (0: only when rung). */
        @Synchronized
        fun await(millis: Long = 0) {
            val until = System.currentTimeMillis() + millis
            while (!rung) {
                val left = if (millis == 0L) 0L else until - System.currentTimeMillis()
                if (millis != 0L && left <= 0) break
                (this as Object).wait(left)
            }
            rung = false
        }
    }

    private companion object {
        /** The contract's limits for one call: 500 events, 2 MB. Half the bytes leaves room for surprises. */
        const val MAX_EVENTS = 500
        const val MAX_BYTES = 1_000_000
        const val WAIT_SECONDS = 25
        const val NOW = -1L
        const val UNTIL_NUDGED = 0L
    }
}
