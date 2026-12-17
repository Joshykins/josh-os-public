package os.josh.phone

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * The four calls in docs/phone.md, and what each answer means for the
 * app. Nothing here retries or remembers; Bridge decides what to do next.
 */
class Api(private val server: String) {

    sealed interface Answer {
        /** 200: taken. */
        data class Ok(val body: JSONObject) : Answer
        /** 401: the server does not know our token (or, when pairing, the page is signed out). */
        data object Unpaired : Answer
        /** 413: too much in one call. */
        data object TooLarge : Answer
        /** 400, 403, 405…: the app said something wrong. The same body must not be sent again. */
        data class Refused(val status: Int, val why: String) : Answer
        /** 5xx or no answer at all: try the same thing again later. */
        data object Down : Answer
    }

    /** Trades the signed-in page's cookie for a token of our own. */
    fun pair(cookie: String, deviceId: String, name: String): Answer =
        call("POST", "/api/phone/pair", JSONObject().put("deviceId", deviceId).put("name", name), cookie = cookie)

    fun history(token: String, page: JSONObject): Answer = call("POST", "/api/phone/history/result", page, token = token)

    fun beeper(token: String, body: JSONObject): Answer = call("POST", "/api/phone/beeper/android", body, token = token)

    fun reaction(token: String, deviceId: String, command: String, state: String): Answer =
        call("POST", "/api/phone/rcs/result", JSONObject().put("deviceId", deviceId)
            .put("command", command).put("state", state), token = token)

    fun typing(token: String, deviceId: String, routes: Collection<String>): Answer =
        call("POST", "/api/phone/typing", JSONObject().put("deviceId", deviceId).put("routes", JSONArray(routes)),
            token = token, readTimeout = 3_000)

    fun contacts(token: String, snapshot: JSONObject): Answer = call("POST", "/api/phone/contacts", snapshot, token = token)

    fun events(token: String, deviceId: String, events: JSONArray): Answer =
        call("POST", "/api/phone/events", JSONObject().put("deviceId", deviceId).put("events", events), token = token)

    /** Held open by the server for up to [waitSeconds]; answers early when there is something to do. */
    fun commands(token: String, deviceId: String, waitSeconds: Int): Answer = call(
        "GET",
        "/api/phone/commands?deviceId=${URLEncoder.encode(deviceId, "UTF-8")}&wait=$waitSeconds&history=1&media=1&reactions=1",
        token = token,
        // The contract: read timeout = wait + 15 s, so a slow answer is not mistaken for a dead line.
        readTimeout = (waitSeconds + 15) * 1000,
    )

    fun ack(token: String, deviceId: String, results: JSONArray): Answer =
        call("POST", "/api/phone/commands/ack", JSONObject().put("deviceId", deviceId).put("results", results), token = token)

    private fun call(
        method: String,
        path: String,
        body: JSONObject? = null,
        token: String? = null,
        cookie: String? = null,
        readTimeout: Int = 20_000,
    ): Answer {
        val connection = try {
            URL(server + path).openConnection() as HttpURLConnection
        } catch (e: IOException) {
            return Answer.Down
        }
        try {
            connection.requestMethod = method
            connection.connectTimeout = 10_000
            connection.readTimeout = readTimeout
            connection.setRequestProperty("Accept", "application/json")
            token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
            cookie?.let { connection.setRequestProperty("Cookie", it) }
            if (body != null) {
                val bytes = body.toString().toByteArray(Charsets.UTF_8)
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            val status = connection.responseCode
            val text = (if (status < 400) connection.inputStream else connection.errorStream)
                ?.use { it.readBytes().toString(Charsets.UTF_8) }
                .orEmpty()
            return when {
                status == 200 -> Answer.Ok(runCatching { JSONObject(text) }.getOrElse { JSONObject() })
                status == 401 -> Answer.Unpaired
                status == 413 -> Answer.TooLarge
                // 408 and 429 are "not now", like a server that is down.
                status >= 500 || status == 408 || status == 429 -> Answer.Down
                else -> Answer.Refused(status, runCatching { JSONObject(text).optString("error") }.getOrDefault(""))
            }
        } catch (e: IOException) {
            return Answer.Down
        } catch (e: SecurityException) {
            // No INTERNET permission can only be a broken build; treat it as "no network".
            return Answer.Down
        } finally {
            connection.disconnect()
        }
    }
}
