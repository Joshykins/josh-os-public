package os.josh.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import os.josh.phone.PhoneMedia.Part

class PhoneMediaTest {
    @Test fun selectsRealPartsAtTheirDisplayedOffsets() {
        val gif = Part(2, "image/gif", null)
        val photo = Part(4, "image/jpeg", null)
        val caption = "🌷\n[GIF]"
        val parts = listOf(Part(1, "application/smil", null), gif, Part(3, "text/plain", caption), photo)
        assertEquals(gif, PhoneMedia.select(null, parts, 0))
        assertNull(PhoneMedia.select(null, parts, 6))
        assertNull(PhoneMedia.select(null, parts, 9))
        assertEquals(photo, PhoneMedia.select(null, parts, 7 + caption.length))
        assertNull(PhoneMedia.select(null, parts, -1))
    }

    @Test fun enforcesPrivacyEvenWhenImageComesFirst() {
        val audio = Part(1, "audio/mp4", null)
        val video = Part(2, "video/mp4", null)
        assertEquals(audio, PhoneMedia.select(null, listOf(audio), 0))
        assertEquals(video, PhoneMedia.select(null, listOf(video), 0))
        assertNull(PhoneMedia.select("Your verification code", listOf(video, Part(3, "text/plain", "123456")), 0))
        assertNull(PhoneMedia.select(null, listOf(Part(1, "application/pdf", null)), 0))
    }
}
