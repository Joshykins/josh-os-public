package os.josh.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The JSON the server is sent must match docs/phone.md field for field. */
class PhoneEventTest {
    @Test
    fun `a notification carries its fields and leaves out what it does not have`() {
        val json = PhoneEvent(
            kind = PhoneEvent.NOTIFICATION,
            key = "0|com.whatsapp|1|sam|10123",
            at = 1796436978000,
            app = "com.whatsapp",
            appName = "WhatsApp",
            sender = "Sam",
            thread = "sam-shortcut-id",
            title = "Sam",
            text = "Are we still on for lunch?",
            canReply = true,
        ).toJson()
        assertEquals("notification", json.getString("kind"))
        assertEquals("0|com.whatsapp|1|sam|10123", json.getString("key"))
        assertEquals(1796436978000, json.getLong("at"))
        assertEquals("com.whatsapp", json.getString("app"))
        assertEquals("Sam", json.getString("sender"))
        assertTrue(json.getBoolean("canReply"))
        for (absent in listOf("direction", "removed", "history")) assertFalse(absent, json.has(absent))
    }

    @Test
    fun `a text the user sent says so, and history is flagged`() {
        val json = PhoneEvent(kind = PhoneEvent.TEXT, key = "sms:881", at = 5, thread = "+15550001", text = "On my way", outgoing = true, history = true).toJson()
        assertEquals("out", json.getString("direction"))
        assertTrue(json.getBoolean("history"))
        assertFalse(json.has("app"))
        assertFalse(json.has("canReply"))
    }

    @Test
    fun `a removal is only a key and a time`() {
        val json = PhoneEvent.removed("0|com.whatsapp|1|sam|10123", 9).toJson()
        assertTrue(json.getBoolean("removed"))
        assertEquals(setOf("kind", "key", "at", "removed"), json.keys().asSequence().toSet())
    }

    @Test
    fun `long strings are cut to what the server keeps`() {
        val json = PhoneEvent(kind = PhoneEvent.NOTIFICATION, key = "k", at = 1, title = "t".repeat(900), text = "x".repeat(9000)).toJson()
        assertEquals(500, json.getString("title").length)
        assertEquals(8000, json.getString("text").length)
    }
}
