package os.josh.phone

import android.webkit.PermissionRequest
import java.net.URI
import java.net.URL

/** The extra capabilities of the hosted page. The debug build uses Chromium's localhost secure context. */
internal class WebMedia(server: String, debug: Boolean) {
    private val home = URI(server)
    private val secure = home.scheme == "https" || (debug && server == "http://localhost:4477")

    private fun trusted(address: String?): URI? {
        if (!secure || address == null) return null
        val uri = runCatching { URI(address) }.getOrNull() ?: return null
        return uri.takeIf {
            it.scheme == home.scheme && it.host != null && it.host.equals(home.host, ignoreCase = true) &&
                it.rawUserInfo == null && it.effectivePort() == home.effectivePort()
        }
    }

    private fun URI.effectivePort() = if (scheme == "https" && port == -1) 443 else port

    fun trusts(page: String?) = trusted(page) != null

    fun mayRecord(page: String?, origin: String, resources: Array<String>) =
        trusts(page) && trusts(origin) && resources.singleOrNull() == PermissionRequest.RESOURCE_AUDIO_CAPTURE

    fun download(page: String?, address: String): URL? {
        if (!trusts(page)) return null
        val uri = trusted(address) ?: return null
        if (uri.rawPath != "/api/gm/media" || uri.rawQuery.isNullOrBlank() || uri.rawFragment != null) return null
        return uri.toURL()
    }
}

/** A file input may mix extensions with MIME types. Our camera intent produces JPEGs. */
internal class UploadTypes(accept: Array<String>, lookup: (String) -> String?) {
    val types = accept.flatMap { it.split(',') }.mapNotNull {
        val type = it.trim().lowercase()
        if (type.startsWith('.')) lookup(type.drop(1)) else type.takeIf { '/' in it }
    }.distinct()
    val acceptsPhoto = types.isEmpty() || types.any { it == "image/*" || it == "image/jpeg" || it == "*/*" }
    val imagesOnly = types.isNotEmpty() && types.all { it.startsWith("image/") }
}
