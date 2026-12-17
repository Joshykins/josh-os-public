package os.josh.phone

import java.io.ByteArrayOutputStream
import org.junit.Assert.*
import org.junit.Test

class HostedMessagesTest {
    @Test fun onlyAnExplicitHttpsOriginIsAccepted() {
        assertEquals("https://bridge.example:8443", HostedMessages.origin("https://bridge.example:8443/"))
        for (bad in listOf("http://host", "https://user@host", "https://host?token", "https://host/#secret",
            "https://host/path", "https://host:0", "https://host:65536", "file:///private")) {
            assertTrue(bad, runCatching { HostedMessages.origin(bad) }.isFailure)
        }
        assertEquals("ABCD2345EFGH6722", HostedMessages.code("abcd-2345 efgh-6722"))
        assertTrue(runCatching { HostedMessages.code("not a code") }.isFailure)
    }

    @Test fun limitsDownloadsBeforeWritingExcessBytes() {
        val out = ByteArrayOutputStream()
        HostedMessages.copy("hello".byteInputStream(), out, 5)
        assertEquals("hello", out.toString())
        assertTrue(runCatching { HostedMessages.copy("hello".byteInputStream(), out, 4) }.isFailure)
        assertTrue(runCatching { HostedMessages.copy("".byteInputStream(), out, 4) }.isFailure)
    }
}
