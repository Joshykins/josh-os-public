package os.josh.phone

import android.content.Context
import android.os.Build
import android.util.Log
import android.webkit.CookieManager
import java.util.UUID

/**
 * How the phone gets a token of its own, with nothing for the user to do.
 *
 * Signing in on the josh-os page (inside this app) leaves a session
 * cookie in the WebView. That cookie is shown to the server once, in
 * exchange for a device token; the token is what every later call
 * carries. The owner's secret is never seen here, and the cookie is
 * never kept: it is read, used, and stays where the WebView had it.
 */
class Pairing(context: Context, private val api: Api) {
    private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)

    /** This phone's name for itself on the server: made once, kept for good. */
    val deviceId: String = prefs.getString(DEVICE, null) ?: UUID.randomUUID().toString().also {
        prefs.edit().putString(DEVICE, it).apply()
    }

    @Volatile
    private var token: String? = prefs.getString(TOKEN, null)?.let(Vault::open)

    /** A cookie the server already said no to; asking again with it would only be asked no again. */
    @Volatile
    private var refusedCookie: String? = null

    fun token(): String? = token

    /** The server no longer knows this token: drop it, so the next pass pairs again. */
    fun forget(rejected: String) {
        if (token != rejected) return
        token = null
        prefs.edit().remove(TOKEN).apply()
    }

    enum class Outcome { PAIRED, SIGNED_OUT, DOWN }

    /** Tries to pair with whatever session the WebView holds right now. */
    fun pair(): Outcome {
        val cookie = try {
            CookieManager.getInstance().getCookie(Server.URL)
        } catch (e: Exception) {
            // No WebView on this device at the moment (it is being updated, say).
            null
        }
        if (cookie.isNullOrBlank() || cookie == refusedCookie) return Outcome.SIGNED_OUT

        return when (val answer = api.pair(cookie, deviceId, Build.MODEL ?: "Phone")) {
            is Api.Answer.Ok -> {
                val fresh = answer.body.optString("token")
                if (fresh.isEmpty()) return Outcome.DOWN
                token = fresh
                prefs.edit().putString(TOKEN, Vault.lock(fresh)).apply()
                refusedCookie = null
                Log.i(TAG, "paired")
                Outcome.PAIRED
            }
            Api.Answer.Down -> Outcome.DOWN
            else -> {
                // Signed out, or a cookie from an older sign-in. A new sign-in brings a new cookie.
                refusedCookie = cookie
                Outcome.SIGNED_OUT
            }
        }
    }

    private companion object {
        const val DEVICE = "deviceId"
        const val TOKEN = "token"
    }
}
