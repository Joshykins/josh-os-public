package os.josh.phone

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.ContactsContract
import android.provider.Telephony
import android.telephony.PhoneNumberUtils
import android.telephony.TelephonyManager
import android.util.Log
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Reads text messages out of Android's own SMS store and queues them as
 * events. The app is not the SMS app; it only reads (READ_SMS).
 *
 * How it keeps its place: SMS rows have ids that only go up, so it
 * remembers the highest id it has dealt with. A text being sent sits in
 * the store as "outbox" first and becomes "sent" under the same id, so
 * unfinished rows are remembered separately and looked at again.
 */
class Texts(private val parts: Parts) {
    private val app = parts.app
    private val store = parts.store

    /** One thread, so two scans never run over each other. */
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "josh-os-texts").apply { isDaemon = true } }
    private val watching = AtomicBoolean(false)
    private val scanQueued = AtomicBoolean(false)
    private val main = Handler(Looper.getMainLooper())

    fun allowed(): Boolean = app.checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED

    /** Starts watching the SMS store. Does nothing until the permission is there; safe to call again. */
    fun start() {
        if (!allowed()) return
        parts.mms.start()
        if (!watching.compareAndSet(false, true)) return
        try {
            app.contentResolver.registerContentObserver(Telephony.Sms.CONTENT_URI, true, object : ContentObserver(main) {
                override fun onChange(selfChange: Boolean) = scanSoon()
            })
        } catch (e: SecurityException) {
            watching.set(false)
            return
        }
        scanSoon()
    }

    /**
     * Looks for new texts shortly. The store changes several times for
     * one message (written, marked read…); waiting a moment makes that one scan.
     */
    fun scanSoon() {
        if (!scanQueued.compareAndSet(false, true)) return
        main.postDelayed({
            scanQueued.set(false)
            worker.execute {
                try {
                    scan()
                } catch (e: Exception) {
                    // A revoked permission or a store that is busy: the next change tries again.
                    Log.w(TAG, "texts: ${e.javaClass.simpleName}")
                }
            }
        }, 400)
    }

    private fun scan() {
        if (!allowed()) return
        // History waits for pairing, so it is uploaded once, to the server the user signed in to.
        if (parts.pairing.token() == null) return
        val now = System.currentTimeMillis()

        if (store.note(HISTORY_DONE) == null) {
            // First run: the last 30 days, flagged as history so nothing in it asks for attention.
            val upper = newestId()
            val count = report("_id <= $upper AND date >= ${now - HISTORY_DAYS * DAY}", history = true, now = now)
            store.note(CURSOR, upper.toString())
            store.note(HISTORY_DONE, "1")
            Log.i(TAG, "texts: uploaded history ($count)")
        } else {
            val cursor = store.note(CURSOR)?.toLongOrNull() ?: 0
            val waiting = waitingIds(now)
            val again = if (waiting.isEmpty()) "" else " OR ${Telephony.Sms._ID} IN (${waiting.keys.joinToString(",")})"
            report("${Telephony.Sms._ID} > $cursor$again", history = false, now = now, cursor = cursor, waiting = waiting)
        }
        parts.bridge.nudge()
    }

    /** Queues the rows matching [where]; returns how many were queued. */
    private fun report(where: String, history: Boolean, now: Long, cursor: Long = 0, waiting: Map<Long, Long> = emptyMap()): Int {
        var highest = cursor
        var queued = 0
        val stillWaiting = HashMap<Long, Long>()
        val names = HashMap<String, String?>()

        // On Android 17 the provider may also expose restricted chat copies. Keep
        // those out of the general SMS feed, which includes unsaved numbers.
        val columns = if (Build.VERSION.SDK_INT >= 37) null else COLUMNS
        checkNotNull(app.contentResolver.query(Telephony.Sms.CONTENT_URI, columns, where, null, "${Telephony.Sms._ID} ASC")).use { rows ->
            val (idCol, addressCol, bodyCol, dateCol, typeCol) = COLUMNS.take(5).map { rows.getColumnIndexOrThrow(it) }
            val creatorCol = rows.getColumnIndex("creator")
            val restricted = rows.getColumnIndex("restricted")
            while (rows.moveToNext()) {
                val id = rows.getLong(idCol)
                highest = maxOf(highest, id)
                if (restricted >= 0 && rows.getInt(restricted) != 0) continue
                val address = rows.getString(addressCol)?.trim().orEmpty()
                val body = rows.getString(bodyCol).orEmpty()
                val at = rows.getLong(dateCol)
                val type = rows.getInt(typeCol)

                val outgoing = when (type) {
                    Telephony.Sms.MESSAGE_TYPE_INBOX -> false
                    Telephony.Sms.MESSAGE_TYPE_SENT -> true
                    Telephony.Sms.MESSAGE_TYPE_OUTBOX, Telephony.Sms.MESSAGE_TYPE_QUEUED, Telephony.Sms.MESSAGE_TYPE_FAILED -> {
                        // Not sent yet (or being tried again). Look at it again later, for a day at most.
                        val since = waiting[id] ?: now
                        if (now - since < DAY) stillWaiting[id] = since
                        continue
                    }
                    else -> continue // drafts
                }
                if (address.isEmpty() || body.isEmpty()) continue
                val number = normal(address)
                if (parts.google.route(number) != null) continue
                // The copy of a text this app sent for a command: the server already has it.
                val creator = if (creatorCol >= 0) rows.getString(creatorCol) else null
                if (outgoing && (creator == app.packageName || (creator.isNullOrBlank() && store.takeOwnText(number, body, now)))) continue
                // The privacy rule, before anything is queued: login codes stay here, old ones too.
                if (Privacy.textIsPrivate(body)) continue

                store.addEvent(
                    PhoneEvent(
                        kind = PhoneEvent.TEXT,
                        key = "sms:$id",
                        at = at,
                        sender = names.getOrPut(address) { contactName(address) },
                        thread = number,
                        text = body,
                        outgoing = outgoing,
                        history = history,
                        external = outgoing && !creator.isNullOrBlank(),
                    ),
                )
                queued++
            }
        }
        store.note(WAITING, stillWaiting.entries.joinToString(",") { "${it.key}:${it.value}" })
        if (!history) store.note(CURSOR, highest.toString())
        return queued
    }

    private fun waitingIds(now: Long): Map<Long, Long> =
        store.note(WAITING).orEmpty().split(',').mapNotNull { entry ->
            val (id, since) = entry.split(':').takeIf { it.size == 2 } ?: return@mapNotNull null
            (id.toLongOrNull() ?: return@mapNotNull null) to (since.toLongOrNull() ?: now)
        }.toMap()

    private fun newestId(): Long =
        // Only the first row is read; the store does not take a LIMIT on every Android version.
        app.contentResolver.query(Telephony.Sms.CONTENT_URI, arrayOf(Telephony.Sms._ID), null, null, "${Telephony.Sms._ID} DESC")
            ?.use { if (it.moveToFirst()) it.getLong(0) else 0 } ?: 0

    /**
     * True when a received text with these words is in the store around
     * [at]. Used for the RCS gap: a Messages notification with no SMS
     * behind it is an RCS chat, which exists nowhere else.
     */
    fun hasReceived(words: String, at: Long): Boolean {
        if (!allowed()) return false
        val wanted = words.trim()
        if (wanted.isEmpty()) return false
        val where = "${Telephony.Sms.TYPE} = ${Telephony.Sms.MESSAGE_TYPE_INBOX} AND ${Telephony.Sms.DATE} BETWEEN ${at - RCS_WINDOW} AND ${at + RCS_WINDOW}"
        return try {
            app.contentResolver.query(Telephony.Sms.CONTENT_URI, arrayOf(Telephony.Sms.BODY), where, null, null)?.use { rows ->
                while (rows.moveToNext()) {
                    val body = rows.getString(0)?.trim().orEmpty()
                    if (body.isNotEmpty() && (body == wanted || wanted.endsWith(body))) return true
                }
                false
            } ?: false
        } catch (e: Exception) {
            // If the store cannot be read, say "yes": dropping a duplicate beats sending one twice.
            true
        }
    }

    /** The number in one form every time (+15550001 when it can be), so a conversation is one thread. */
    fun normal(address: String): String {
        val telephony = app.getSystemService(TelephonyManager::class.java)
        val country = sequenceOf(telephony?.networkCountryIso, telephony?.simCountryIso, Locale.getDefault().country)
            .firstOrNull { !it.isNullOrBlank() }?.uppercase(Locale.ROOT) ?: "US"
        // Short codes and names ("VODAFONE") have no such form; they stay as they are.
        return PhoneNumberUtils.formatNumberToE164(address, country) ?: address
    }

    /** The contact's name, when contacts may be read and there is one. */
    internal fun contactName(address: String): String? {
        if (app.checkSelfPermission(Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) return null
        return try {
            val lookup = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(address))
            app.contentResolver.query(lookup, arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null }
        } catch (e: Exception) {
            null
        }
    }

    private companion object {
        val COLUMNS = arrayOf(Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE, Telephony.Sms.TYPE, "creator")
        const val DAY = 24 * 60 * 60_000L
        const val HISTORY_DAYS = 30
        /** How far apart a notification and its SMS row may be and still be the same message. */
        const val RCS_WINDOW = 2 * 60_000L
        const val CURSOR = "sms.cursor"
        const val WAITING = "sms.waiting"
        const val HISTORY_DONE = "sms.history"
    }
}
