package os.josh.phone

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import android.provider.Telephony
import android.util.Log
import org.json.JSONObject
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors

/** Read one requested attachment through the paired connection. No arbitrary URIs or file paths. */
class PhoneMedia(private val parts: Parts) {
    private val resolver = parts.app.contentResolver
    private val worker = Executors.newFixedThreadPool(2) { Thread(it, "josh-os-media").apply { isDaemon = true } }

    fun fetch(job: JSONObject, token: String) {
        worker.execute {
            val id = runCatching { UUID.fromString(job.getString("id")) }.getOrNull() ?: return@execute
            try {
                if (job.getString("mid").startsWith("gm:")) {
                    val temp = File.createTempFile("gm-", ".part", parts.app.cacheDir)
                    ParcelFileDescriptor.open(temp, ParcelFileDescriptor.MODE_READ_WRITE).use { file ->
                        check(temp.delete())
                        val type = parts.google.download(job, file)
                        val size = file.statSize
                        require(size in 1..MAX_BYTES)
                        android.system.Os.lseek(file.fileDescriptor, 0L, android.system.OsConstants.SEEK_SET)
                        ParcelFileDescriptor.AutoCloseInputStream(file).use { send(id, token, type, it, size) }
                    }
                    return@execute
                }
                val attachment = find(job)
                val uri = Uri.parse("content://mms/part/${attachment.id}")
                checkNotNull(resolver.openAssetFileDescriptor(uri, "r")).use { file ->
                    require(file.length != 0L && file.length <= MAX_BYTES)
                    file.createInputStream().use { send(id, token, attachment.type, it, file.length) }
                }
            } catch (e: Exception) {
                Log.w(TAG, "media: ${e.javaClass.simpleName}")
                runCatching { send(id, token, "application/octet-stream", null, 0) }
            }
        }
    }

    private fun find(job: JSONObject): Part {
        check(parts.texts.allowed())
        check(parts.app.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED)
        val number = job.getString("number")
        check(parts.mms.savedContact(number))
        val mid = job.getLong("mid")
        val threads = parts.history.threads(number)
        val where = "_id=? AND date=? AND msg_box IN (1,2) AND m_type IN (128,132)"
        val args = arrayOf(mid.toString(), (job.getLong("at") / 1000).toString())
        val subject = checkNotNull(resolver.query(Telephony.Mms.CONTENT_URI, arrayOf("thread_id", "sub"), where, args, null)).use {
            check(it.moveToFirst() && it.getLong(0) in threads)
            it.getString(1)
        }
        val list = mutableListOf<Part>()
        val columns = arrayOf("_id", "ct", "text")
        checkNotNull(resolver.query(Uri.parse("content://mms/part"), columns, "mid=?", arrayOf(mid.toString()), "seq ASC, _id ASC")).use {
            while (it.moveToNext()) list.add(Part(it.getLong(0), it.getString(1) ?: continue, it.getString(2)))
        }
        return checkNotNull(select(subject, list, job.getInt("offset")))
    }

    private fun send(id: UUID, token: String, type: String, input: InputStream?, length: Long) {
        val connection = URL("${Server.URL}/api/phone/media/$id").openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.requestMethod = "POST"
            connection.connectTimeout = 10_000
            connection.readTimeout = 35_000
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("Content-Type", type)
            connection.doOutput = true
            if (length >= 0) connection.setFixedLengthStreamingMode(length) else connection.setChunkedStreamingMode(64 * 1024)
            connection.outputStream.use { out ->
                val buffer = ByteArray(64 * 1024)
                var size = 0L
                while (input != null) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    size += count
                    require(size <= MAX_BYTES)
                    out.write(buffer, 0, count)
                }
            }
            if (connection.responseCode != 200) Log.w(TAG, "media: refused ${connection.responseCode}")
        } finally {
            connection.disconnect()
        }
    }

    internal data class Part(val id: Long, val type: String, val text: String?)

    companion object {
        private const val MAX_BYTES = 32L * 1024 * 1024
        private val typePattern = Regex("""(image|video|audio)/[a-zA-Z0-9.+-]+""")

        // Offsets use UTF-16 in both Kotlin and the browser. A literal "[GIF]" is never a file.
        internal fun select(subject: String?, list: List<Part>, offset: Int): Part? {
            ConversationHistory.mmsBody(subject, list.map { it.type to it.text }) ?: return null
            var start = 0
            for (part in list) {
                val label = ConversationHistory.partLabel(part.type, part.text) ?: continue
                if (start == offset && typePattern.matches(part.type)) return part
                start += label.length + 1
            }
            return null
        }
    }
}
