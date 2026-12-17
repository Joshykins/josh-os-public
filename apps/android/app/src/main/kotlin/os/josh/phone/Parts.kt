package os.josh.phone

import android.content.Context
import android.net.Uri

/** One word for every log line, so `adb logcat -s josh-os` shows the app and nothing else. */
const val TAG = "josh-os"

/** Where josh-os lives. Set when the app is built (see app/build.gradle.kts); never asked of the user. */
object Server {
    val URL: String = BuildConfig.SERVER_URL

    /** True for an address on josh-os itself; anything else belongs in the browser. */
    fun owns(uri: Uri): Boolean {
        val home = Uri.parse(URL)
        return uri.scheme == home.scheme && uri.host == home.host && uri.port == home.port
    }
}

/**
 * The long-lived pieces, made once per process and shared by the screen,
 * the notification listener and the receivers.
 */
class Parts private constructor(val app: Context) {
    val store = Store(app)
    val api = Api(Server.URL)
    val pairing = Pairing(app, api)
    val bridge = Bridge(this)
    val texts = Texts(this)
    val contacts = Contacts(this)
    val beeper = BeeperReader(this)
    val updates = PhoneUpdates(this)
    val history = ConversationHistory(this)
    val mms = MmsSync(this)
    val google = GoogleMessages(this)
    val media = PhoneMedia(this)
    val commands = Commands(this)

    companion object {
        @Volatile
        private var made: Parts? = null

        fun of(context: Context): Parts =
            made ?: synchronized(this) { made ?: Parts(context.applicationContext).also { made = it } }
    }
}
