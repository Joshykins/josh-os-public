package os.josh.phone

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class GoogleMessagesTest {
    private fun row(body: String) = JSONObject().put("at", 5000).put("id", "81").put("transport", "RCS")
        .put("parts", JSONArray().put(JSONObject().put("type", "text/plain").put("text", body))
            .put(JSONObject().put("type", "image/jpeg").put("key", "private").put("mediaID", "remote")))

    @Test fun keepsPrivateDataOffTheQueue() {
        for (subject in listOf("", "Login code")) {
            val text = if (subject.isEmpty()) "Your OTP is 123456" else "123456"
            assertNull(GoogleMessages.event("+12025550123", "1", "Sam", row(text).put("subject", subject), 10000))
        }
        assertNull(GoogleMessages.event("+12025550123", "1", "Sam", row("Your login code is 123456"), 1))
    }

    @Test fun onlyForwardsApprovedFieldsWithStableIdentityAndActualMediaOffsets() {
        val row = row("🌷")
        val incoming = GoogleMessages.event("+12025550123", "17", "Sam", row, 4999)!!
        assertEquals("gm:17:81", incoming.key)
        assertEquals("RCS", incoming.transport)
        assertFalse(incoming.history)
        assertEquals("🌷\n[Picture]", incoming.text)
        assertEquals(listOf(3), incoming.mediaOffsets)
        assertFalse(incoming.toJson().toString().contains("private"))
        assertFalse(incoming.toJson().toString().contains("remote"))
        val old = GoogleMessages.event("+12025550123", "17", "Sam", row.put("out", true), 5000)!!
        assertTrue(old.outgoing)
        assertTrue(old.history)
    }

    @Test fun onlyOutgoingRcsCanHaveAReceipt() {
        val sample = row("ok").put("receipt", "Read")
        fun event() = GoogleMessages.event("+12025550123", "17", null, sample, 1)!!.toJson()
        assertFalse(event().has("receipt"))
        sample.put("out", true)
        assertEquals("Read", event().getString("receipt"))
        sample.put("transport", "SMS")
        assertFalse(event().has("receipt"))
    }

    @Test fun discoverySkipsAmbiguousLinkedAndExcludedNumbers() {
        val chats = (1..4).map { GoogleMessages.Choice("+1202555012$it", "$it", "Sam") }
        val duplicate = chats.first().copy(chat = "5")
        assertEquals(listOf(chats.last()), GoogleMessages.discoverable(chats + duplicate,
            setOf(chats[1].number), setOf(chats[2].number)))
    }
}
