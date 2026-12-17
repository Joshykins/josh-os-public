package os.josh.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MmsPduTest {
    @Test fun pictureAndOptionalCaption() {
        val image = ByteArray(280000) { it.toByte() }
        for (caption in listOf("", "Here's the screenshot 🌤")) {
            val data = MmsPdu.compose("+12025550123", image, caption)
            val fields = String(data, Charsets.ISO_8859_1)
            assertTrue(fields.contains("+12025550123/TYPE=PLMN"))
            assertTrue(fields.contains("image/jpeg"))
            assertEquals(caption.isNotEmpty(), fields.contains("text/plain"))
            val start = data.size - caption.toByteArray().size
            assertEquals(caption, String(data, start, data.size - start, Charsets.UTF_8))
            if (caption.isEmpty()) assertTrue(image.contentEquals(data.copyOfRange(start - image.size, start)))
        }
    }

    @Test(expected = IllegalArgumentException::class)
    fun onlyOneRecipient() {
        MmsPdu.compose("+12025550123,+12025550124", byteArrayOf(1), "")
    }
}
