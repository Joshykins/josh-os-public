package os.josh.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MmsSyncTest {
    @Test fun requiresOneDirectRecipient() {
        assertEquals(42L, MmsSync.singleRecipient("42"))
        for (ids in listOf(null, "", "0", "-1", "1 42", "42,15", "42 42")) assertNull(MmsSync.singleRecipient(ids))
    }

    @Test fun sharesKeysWithPagesAndPreservesBothDirectionsWithoutMakingInboxTasks() {
        for (outgoing in listOf(true, false)) {
            val event = MmsSync.message(123, "+12025550123", 5000, outgoing, null,
                listOf("text/plain" to "hello", "image/jpeg" to "not uploaded"))!!
            assertEquals("mms:123", event.key)
            assertEquals("hello\n[Picture]", event.text)
            assertEquals("+12025550123", event.thread)
            assertEquals(5000L, event.at)
            assertEquals(outgoing, event.outgoing)
            assertTrue(event.history)
        }
    }

    @Test fun dropsPrivateAndUnfinishedRows() {
        assertNull(MmsSync.message(1, "123", 1, true, null, emptyList()))
        assertNull(MmsSync.message(1, "123", 1, true, null, listOf("application/smil" to "metadata")))
        assertNull(MmsSync.message(1, "123", 1, false, "Login code", listOf("text/plain" to "123456")))
        assertNull(MmsSync.message(1, "123", 1, false, null, listOf("text/plain" to "your pin is 9274")))
    }
}

class HistoryPageTest {
    @Test fun tiedPageBoundaryIsExclusiveAcrossBothProviders() {
        for (key in listOf("mms:28", "sms:28")) {
            val mms = key.startsWith("mms")
            assertTrue(ConversationHistory.beforeCursor(999, 1000, mms, 1000, key))
            assertTrue(ConversationHistory.beforeCursor(1000, 27, mms, 1000, key))
            assertTrue(!ConversationHistory.beforeCursor(1000, 28, mms, 1000, key))
            assertTrue(!ConversationHistory.beforeCursor(1000, 29, mms, 1000, key))
            assertTrue(!ConversationHistory.beforeCursor(1001, 1, mms, 1000, key))
            assertEquals(mms, ConversationHistory.beforeCursor(1000, 88, !mms, 1000, key))
        }
        assertTrue(!ConversationHistory.beforeCursor(1000, 1, true, 1000, ""))
    }

    @Test fun distinguishesTypedLabelsFromMediaWithUtf16OffsetsAndFiltersTheWholeMessage() {
        val parts = listOf("text/plain" to "💚\n[Picture]", "application/smil" to null,
            "image/gif" to null, "video/mp4" to null, "audio/amr" to null)
        val message = MmsSync.message(1, "123", 5, true, null, parts)!!
        val offsets = message.toJson().getJSONArray("mediaOffsets")
        assertEquals(3, offsets.length())
        for ((index, label) in listOf("[GIF]", "[Video]", "[Audio]").withIndex()) {
            assertEquals(message.text!!.indexOf(label), offsets.getInt(index))
        }
        assertNull(MmsSync.message(1, "123", 5, false, null, parts + ("text/plain" to "Your login code is 123456")))
    }
}
