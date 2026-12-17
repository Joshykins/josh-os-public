package os.josh.phone

import android.os.ParcelFileDescriptor
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.URI
import java.security.SecureRandom
import javax.net.ssl.HttpsURLConnection

/** Private bridge connection. No links, cookies, intents or web content can choose this origin. */
internal class HostedMessages private constructor(private val origin: String, private val key: String) {
    fun locked(): String = Vault.lock(JSONObject().put("origin", origin).put("key", key).toString())

    fun call(op: String, args: JSONObject = JSONObject(), file: ParcelFileDescriptor? = null): JSONObject {
        if (op == "close") return JSONObject().put("state", "off")
        val path = if (op == "pair") "/v1/pair" else "/v1/messages"
        if (op != "pair") args.put("op", op)
        val body = args.toString().toByteArray()
        require(body.size <= 512 * 1024)
        val conn = URI(origin + path).toURL().openConnection() as HttpsURLConnection
        try {
            conn.requestMethod = "POST"
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.connectTimeout = 8000
            conn.readTimeout = 35000
            conn.setRequestProperty("Authorization", "Bearer $key")
            conn.setRequestProperty("Content-Type", "application/json")
            conn.doOutput = true
            conn.setFixedLengthStreamingMode(body.size)
            conn.outputStream.use { it.write(body) }
            val code = conn.responseCode
            if (code != 200) {
                if (code == 401 || code == 403) return JSONObject().put("state", "denied")
                if (code == 409 && op == "pair") return JSONObject().put("state", "login")
                return JSONObject().put("state", if (op == "send") "unknown" else "unavailable")
            }
            return conn.inputStream.use { input ->
                if (file != null) {
                    check(conn.contentType == "application/octet-stream")
                    ParcelFileDescriptor.AutoCloseOutputStream(ParcelFileDescriptor.dup(file.fileDescriptor)).use {
                        copy(input, it, 32 * 1024 * 1024)
                    }
                    JSONObject().put("state", "ready")
                } else {
                    check(conn.contentType?.substringBefore(';') == "application/json")
                    val out = ByteArrayOutputStream()
                    copy(input, out, 8 * 1024 * 1024)
                    JSONObject(out.toString("UTF-8"))
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        internal fun copy(input: InputStream, output: OutputStream, limit: Int) {
            val buffer = ByteArray(16384)
            var total = 0
            while (true) {
                val count = input.read(buffer)
                if (count == -1) break
                total += count
                require(total <= limit)
                output.write(buffer, 0, count)
            }
            check(total > 0)
        }

        internal fun origin(raw: String): String {
            val uri = URI(raw.trim())
            require(uri.scheme == "https" && !uri.host.isNullOrBlank() && uri.rawUserInfo == null &&
                uri.rawQuery == null && uri.rawFragment == null && uri.rawPath in listOf("", "/") &&
                (uri.port == -1 || uri.port in 1..65535))
            return "https://" + uri.rawAuthority
        }

        internal fun code(raw: String): String = raw.uppercase().replace("-", "").replace(" ", "").also {
            require(it.matches(Regex("[A-Z2-7]{16}")))
        }

        fun new(address: String): HostedMessages {
            val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
            return HostedMessages(origin(address), bytes.joinToString("") { "%02x".format(it) })
        }

        fun open(locked: String): HostedMessages {
            val data = JSONObject(checkNotNull(Vault.open(locked)))
            return HostedMessages(origin(data.getString("origin")), data.getString("key"))
        }
    }
}
