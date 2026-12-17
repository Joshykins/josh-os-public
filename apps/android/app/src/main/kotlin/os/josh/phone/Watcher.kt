package os.josh.phone

import android.content.ComponentName
import android.content.Context
import android.provider.Telephony
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * The notification listener: Android tells it about every notification
 * that appears, changes or goes away, and it passes on the ones the
 * privacy filter allows. Android keeps this service running, so it is
 * also what keeps the connection to josh-os (the Bridge) alive.
 */
class Watcher : NotificationListenerService() {
    private lateinit var parts: Parts

    /** Android calls us on the main thread; the reading and writing happen here, in order. */
    private val worker: ScheduledExecutorService =
        Executors.newSingleThreadScheduledExecutor { Thread(it, "josh-os-watch").apply { isDaemon = true } }

    /** What was last reported for each notification, so an unchanged re-post is not sent again. */
    private val lastReported = HashMap<String, PhoneEvent>()

    override fun onCreate() {
        super.onCreate()
        parts = Parts.of(this)
    }

    override fun onListenerConnected() {
        live = this
        parts.bridge.start()
        parts.texts.start()
        val showing = showing()
        worker.execute { guarded { catchUp(showing) } }
    }

    override fun onListenerDisconnected() {
        if (live === this) live = null
    }

    override fun onDestroy() {
        if (live === this) live = null
        worker.shutdown()
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?, rankingMap: RankingMap?) {
        sbn ?: return
        val ranking = Ranking().takeIf { rankingMap?.getRanking(sbn.key, it) == true }
        worker.execute { guarded { posted(sbn, ranking) } }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?, rankingMap: RankingMap?, reason: Int) {
        sbn ?: return
        worker.execute { guarded { removed(sbn.key) } }
    }

    // --- on the worker thread ---------------------------------------------------------

    /**
     * After (re)connecting: report what is showing, and say "gone" for
     * anything the server knows that left while we were not looking.
     */
    private fun catchUp(showing: List<StatusBarNotification>) {
        val ranks = try {
            currentRanking
        } catch (e: Exception) {
            null
        }
        for (sbn in showing) posted(sbn, Ranking().takeIf { ranks?.getRanking(sbn.key, it) == true })
        val keys = showing.mapTo(HashSet()) { it.key }
        for (key in parts.store.shownKeys()) if (key !in keys) removed(key)
    }

    private fun posted(sbn: StatusBarNotification, ranking: Ranking?) {
        val reading = NotificationReader.read(this, sbn, ranking)
        val drop = Privacy.verdict(reading.candidate, packageName)
        if (drop != null) {
            // The reason only. What was dropped is never written anywhere, the log included.
            Log.d(TAG, "dropped: $drop")
            return
        }
        if (reading.ownEcho) return
        if (sbn.packageName == "com.google.android.apps.messaging" && reading.directNumber != null &&
            parts.google.route(parts.texts.normal(reading.directNumber)) != null) return

        // With SMS access, texts come from the SMS store, so the SMS app's
        // notifications would say everything twice. The exception is an RCS
        // chat, which is in no store: wait a moment for the SMS row to land,
        // and pass the notification on only if none did.
        if (parts.texts.allowed() && sbn.packageName == Telephony.Sms.getDefaultSmsPackage(this)) {
            worker.schedule({
                guarded {
                    val stillShowing = showing(sbn.key).isNotEmpty()
                    if (stillShowing && !parts.texts.hasReceived(reading.newestWords, reading.event.at)) report(reading.event)
                }
            }, RCS_WAIT_MS, TimeUnit.MILLISECONDS)
            return
        }
        report(reading.event)
    }

    private fun report(event: PhoneEvent) {
        if (lastReported[event.key] == event) return
        lastReported[event.key] = event
        parts.store.markShown(event.key)
        parts.store.addEvent(event)
        parts.bridge.nudge()
    }

    private fun removed(key: String) {
        lastReported.remove(key)
        // Only for notifications the server was told about. A "gone" for a
        // dropped one would give away that it existed (its key names the app).
        if (!parts.store.takeShown(key)) return
        parts.store.addEvent(PhoneEvent.removed(key, System.currentTimeMillis()))
        parts.bridge.nudge()
    }

    // --- for commands -------------------------------------------------------------------

    /** The notifications in the shade now ([key]: just that one). Empty if Android will not say. */
    fun showing(key: String? = null): List<StatusBarNotification> = try {
        (if (key == null) activeNotifications else getActiveNotifications(arrayOf(key)))?.filterNotNull().orEmpty()
    } catch (e: Exception) {
        // Thrown when access was revoked a moment ago, or the list is too big to hand over.
        emptyList()
    }

    /** Clears a notification from the shade. True unless Android refused. */
    fun clear(key: String): Boolean = try {
        cancelNotification(key)
        true
    } catch (e: Exception) {
        false
    }

    private fun guarded(work: () -> Unit) {
        try {
            work()
        } catch (e: Exception) {
            // One odd notification must not take the listener down. The type only: no contents in logs.
            Log.w(TAG, "watcher: ${e.javaClass.simpleName}")
        }
    }

    companion object {
        /** The connected listener, for the code that carries out commands. Null while Android has us unbound. */
        @Volatile
        var live: Watcher? = null
            private set

        private const val RCS_WAIT_MS = 3_000L

        fun component(context: Context) = ComponentName(context, Watcher::class.java)
    }
}
