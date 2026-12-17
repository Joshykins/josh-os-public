package os.josh.phone

import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.widget.Toast
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import kotlin.concurrent.thread

/** Keep the media URL in memory. Only the name and type go to Android's Save dialog. */
internal class MediaDownloads(private val activity: MainActivity) {
    private var pending: URL? = null

    fun chooseDestination(url: URL, disposition: String?, mime: String?) {
        if (pending != null) return
        val type = mime?.substringBefore(';')?.trim()?.takeIf { '/' in it } ?: "application/octet-stream"
        val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(type) ?: "bin"
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(type)
            .putExtra(Intent.EXTRA_TITLE, attachmentName(disposition) ?: "attachment.$extension")
        pending = url
        try {
            @Suppress("DEPRECATION")
            activity.startActivityForResult(intent, MainActivity.SAVE_MEDIA)
        } catch (e: Exception) {
            cancel()
            Toast.makeText(activity, "Can't open the save dialog.", Toast.LENGTH_SHORT).show()
        }
    }

    fun cancel() {
        pending = null
    }

    fun save(destination: Uri?) {
        val url = pending ?: return
        pending = null
        if (destination == null) return
        val app = activity.applicationContext
        thread(name = "save-attachment") {
            val saved = try {
                val cookie = CookieManager.getInstance().getCookie(url.toString())
                check(!cookie.isNullOrBlank())
                copyAttachment(url.openConnection() as HttpURLConnection, cookie) {
                    checkNotNull(app.contentResolver.openOutputStream(destination))
                }
                true
            } catch (e: Exception) {
                false
            }
            Handler(Looper.getMainLooper()).post {
                val message = if (saved) "Attachment saved." else "Couldn't save the attachment."
                Toast.makeText(app, message, Toast.LENGTH_SHORT).show()
            }
        }
    }
}

/** Prefer the UTF-8 filename, even on WebViews whose URLUtil only understands filename=. */
internal fun attachmentName(disposition: String?): String? {
    if (disposition == null) return null
    val encoded = Regex(""";\s*filename\*\s*=\s*UTF-8'[^']*'([^;]+)""", RegexOption.IGNORE_CASE)
        .find(disposition)?.groupValues?.get(1)
    val decoded = encoded?.let { runCatching { URLDecoder.decode(it.replace("+", "%2B"), "UTF-8") }.getOrNull() }
    val plain = Regex(""";\s*filename\s*=\s*("[^"]*"|[^;]+)""", RegexOption.IGNORE_CASE)
        .find(disposition)?.groupValues?.get(1)?.trim()?.removeSurrounding("\"")
    return (decoded ?: plain)?.substringAfterLast('/')?.substringAfterLast('\\')
        ?.replace(Regex("""[\p{Cc}\p{Cf}]"""), "")?.trim(' ', '.')?.take(160)?.ifBlank { null }
}

/** Never follow a redirect with the session cookie or write an error response to the user's file. */
internal fun copyAttachment(connection: HttpURLConnection, cookie: String, output: () -> OutputStream) {
    try {
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 10_000
        connection.readTimeout = 60_000
        connection.setRequestProperty("Cookie", cookie)
        check(connection.responseCode == HttpURLConnection.HTTP_OK)
        check(!connection.contentType.orEmpty().startsWith("text/html", ignoreCase = true))
        val length = connection.contentLengthLong
        val copied = connection.inputStream.use { input -> output().use { input.copyTo(it) } }
        check(length < 0 || copied == length)
    } finally {
        connection.disconnect()
    }
}
