package os.josh.phone

import android.webkit.PermissionRequest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL

class WebMediaTest {
    private val home = "https://josh.example"
    private val page = "$home/#/messages/123"
    private val path = "/api/gm/media?id=some%2Bfile%3D&download=1"
    private val media = WebMedia(home, debug = false)
    private val audio = PermissionRequest.RESOURCE_AUDIO_CAPTURE
    private val video = PermissionRequest.RESOURCE_VIDEO_CAPTURE

    @Test
    fun `only audio on the hosted page and frame is eligible`() {
        assertTrue(media.mayRecord(page, "$home:443/", arrayOf(audio)))
        assertFalse(media.mayRecord(page, home, arrayOf(video)))
        assertFalse(media.mayRecord(page, home, arrayOf(audio, video)))
        assertFalse(media.mayRecord(page, home, arrayOf("future.resource")))
        assertFalse(media.mayRecord(null, home, arrayOf(audio)))
        assertFalse(media.mayRecord("data:text/html,offline", home, arrayOf(audio)))
    }

    @Test
    fun `lookalikes and other origins cannot record or use the session for downloads`() {
        for (foreign in listOf(
            "http://josh.example", "$home:444", "$home.evil.example", "https://a.josh.example",
            "https://evil.example@josh.example", "$home@evil.example", "https://evil.example\\@josh.example",
            "https://josh%2eexample", "file:///josh.example", "null",
        )) {
            assertFalse(foreign, media.mayRecord(page, foreign, arrayOf(audio)))
            assertFalse(foreign, media.mayRecord(foreign, home, arrayOf(audio)))
            assertNull(foreign, media.download(page, foreign + path))
            assertNull(foreign, media.download(foreign, home + path))
        }
    }

    @Test
    fun `only the fixed local test build can use loopback http`() {
        val local = "http://localhost:4477"
        assertTrue(WebMedia(local, debug = true).mayRecord(local, local, arrayOf(audio)))
        assertFalse(WebMedia(local, debug = false).trusts(local))
        assertFalse(WebMedia("http://josh.example", debug = true).trusts("http://josh.example"))
        assertFalse(WebMedia(local, debug = true).trusts("http://localhost:4478"))
    }

    @Test
    fun `the picker accepts mixed document and photo filters without forcing the camera`() {
        val map = mapOf("pdf" to "application/pdf", "jpg" to "image/jpeg")
        val mixed = UploadTypes(arrayOf(".PDF, image/*", "application/pdf"), map::get)
        assertEquals(listOf("application/pdf", "image/*"), mixed.types)
        assertTrue(mixed.acceptsPhoto)
        assertFalse(mixed.imagesOnly)
        assertTrue(UploadTypes(arrayOf(".jpg"), map::get).imagesOnly)
        assertTrue(UploadTypes(arrayOf(""), map::get).acceptsPhoto)
        assertFalse(UploadTypes(arrayOf("image/gif", ".pdf"), map::get).acceptsPhoto)
        assertFalse(UploadTypes(arrayOf("audio/*"), map::get).acceptsPhoto)
    }

    @Test
    fun `only the exact media endpoint with a query can be saved`() {
        assertEquals(home + path, media.download(page, home + path)?.toString())
        for (other in listOf(
            "/api/gm/media", "/api/gm/media?", "/api/gm/media/?id=1", "/api/gm/%6dedia?id=1",
            "/api/gm/media/../pair?id=1", "/api/phone/pair?id=1", "$path#fragment",
        )) assertNull(other, media.download(page, home + other))
    }

    @Test
    fun `filenames retain PDF extension and UTF-8 but drop paths and control characters`() {
        assertEquals("report; final.pdf", attachmentName("""attachment; filename="..\report; final.pdf""""))
        assertEquals("résumé+1.pdf", attachmentName("attachment; filename=file.pdf; filename*=UTF-8''..%2Fr%C3%A9sum%C3%A9+1.pdf"))
        assertEquals("safe.pdf", attachmentName("attachment; filename=safe.pdf; filename*=UTF-8''%"))
        assertEquals("note.pdf", attachmentName("attachment; filename=no\u202Ete.pdf"))
        assertNull(attachmentName("attachment; filename=.."))
        assertNull(attachmentName(null))
    }

    @Test
    fun `PDF bytes are streamed with the page cookie and no redirects or caching`() {
        val file = Response(200)
        val out = ByteArrayOutputStream()
        copyAttachment(file, "session=test") { out }
        assertArrayEquals(file.bytes, out.toByteArray())
        assertEquals("session=test", file.getRequestProperty("Cookie"))
        assertFalse(file.instanceFollowRedirects)
        assertFalse(file.useCaches)
        assertTrue(file.closed)
    }

    @Test
    fun `redirects and login or error pages never reach the output stream`() {
        for (file in listOf(Response(302), Response(401), Response(500), Response(200, "text/html; charset=utf-8"))) {
            assertThrows(IllegalStateException::class.java) {
                copyAttachment(file, "session=test") { throw AssertionError("Opened the output") }
            }
            assertFalse(file.instanceFollowRedirects)
            assertTrue(file.closed)
        }
    }

    @Test
    fun `a truncated transfer does not report success`() {
        val file = Response(200, length = 999)
        assertThrows(IllegalStateException::class.java) {
            copyAttachment(file, "session=test") { ByteArrayOutputStream() }
        }
        assertTrue(file.closed)
    }

    private class Response(
        private val status: Int,
        private val mime: String = "application/pdf",
        private val length: Long? = null,
    ) : HttpURLConnection(URL("https://josh.example/api/gm/media?id=1")) {
        val bytes = "%PDF-1.7\n".toByteArray() + byteArrayOf(0, 1, -1)
        var closed = false
        override fun getResponseCode() = status
        override fun getContentType() = mime
        override fun getContentLengthLong() = length ?: bytes.size.toLong()
        override fun getInputStream() = bytes.inputStream()
        override fun disconnect() { closed = true }
        override fun connect() = Unit
        override fun usingProxy() = false
    }
}
