package os.josh.phone

import android.Manifest
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.telephony.PhoneNumberUtils
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** One complete address book per phone. A rename or deletion replaces the old snapshot. */
class Contacts(private val parts: Parts) {
    private val app = parts.app
    private val worker = Executors.newSingleThreadScheduledExecutor { Thread(it, "josh-os-contacts").apply { isDaemon = true } }
    private var scheduled: ScheduledFuture<*>? = null
    private var watching = false
    private var uploaded: String? = null
    private val backoff = Backoff(5000, 300_000)
    private val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) = refresh()
    }

    @Synchronized
    fun refresh(delay: Long = 1500) {
        scheduled?.cancel(false)
        scheduled = worker.schedule({
            try {
                sync()
            } catch (e: Exception) {
                Log.w(TAG, "contacts: ${e.javaClass.simpleName}")
                refresh(backoff.next())
            }
        }, delay, TimeUnit.MILLISECONDS)
    }

    private fun sync() {
        val token = parts.pairing.token() ?: return
        val allowed = app.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED
        if (allowed && !watching) {
            app.contentResolver.registerContentObserver(ContactsContract.Contacts.CONTENT_URI, true, observer)
            watching = true
        }
        val contacts = JSONArray()
        val numbers = mutableSetOf<String>()
        if (allowed) {
            val seen = mutableSetOf<Pair<String, String>>()
            val columns = arrayOf(Phone.DISPLAY_NAME, Phone.NUMBER, Phone.NORMALIZED_NUMBER)
            checkNotNull(app.contentResolver.query(Phone.CONTENT_URI, columns, null, null, null)).use { rows ->
                while (rows.moveToNext()) {
                    val name = rows.getString(0)?.trim()?.take(200).orEmpty()
                    val raw = rows.getString(1)?.trim().orEmpty()
                    if (name.isBlank() || !DIALABLE.matches(raw)) continue
                    val number = rows.getString(2)?.takeIf { NUMBER.matches(it) }
                        ?: PhoneNumberUtils.normalizeNumber(parts.texts.normal(raw))
                    if (NUMBER.matches(number) && seen.add(name to number)) {
                        numbers.add(number)
                        contacts.put(JSONObject().put("name", name).put("number", number).put("rcs", parts.google.route(number)))
                    }
                }
            }
        }
        val snapshot = JSONObject().put("allowed", allowed).put("contacts", contacts).put("deviceId", parts.pairing.deviceId)
        val encoded = snapshot.toString()
        parts.mms.contacts(numbers)
        if (encoded == uploaded) return
        when (val result = parts.api.contacts(token, snapshot)) {
            is Api.Answer.Ok -> {
                check(result.body.optInt("count", -1) == contacts.length())
                uploaded = encoded
                backoff.reset()
                Log.i(TAG, "contacts: synced ${contacts.length()} numbers")
            }
            Api.Answer.Down -> refresh(backoff.next())
            Api.Answer.Unpaired -> parts.bridge.nudge()
            else -> Log.w(TAG, "contacts: server rejected snapshot")
        }
    }

    private companion object {
        val DIALABLE = Regex("""[+0-9().\s-]+""")
        val NUMBER = Regex("""\+?[0-9]{3,20}""")
    }
}
