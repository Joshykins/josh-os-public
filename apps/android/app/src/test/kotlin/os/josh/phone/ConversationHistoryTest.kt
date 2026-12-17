package os.josh.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ConversationHistoryTest {
    @Test fun readsTextAndLabelsMedia() {
        val parts = listOf("application/smil" to "markup", "text/plain" to "hello", "image/gif" to null)
        assertEquals("hello\n[GIF]", ConversationHistory.mmsBody(null, parts))
        assertEquals("[Picture]", ConversationHistory.mmsBody(null, listOf("image/jpeg" to null)))
    }

    @Test fun dropsTheWholeMessageWhenSensitive() {
        assertNull(ConversationHistory.mmsBody("Verification code", listOf("text/plain" to "123456", "image/jpeg" to null)))
        assertNull(ConversationHistory.mmsBody(null, listOf("text/plain" to "Your login code is 123456")))
    }
}
