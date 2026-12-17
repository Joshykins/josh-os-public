package os.josh.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class BackoffTest {
    @Test
    fun `waits one second, doubles, and stops at a minute`() {
        val backoff = Backoff()
        val waits = List(9) { backoff.next() }
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 32_000L, 60_000L, 60_000L, 60_000L), waits)
    }

    @Test
    fun `an answer starts it over`() {
        val backoff = Backoff()
        repeat(5) { backoff.next() }
        backoff.reset()
        assertEquals(1_000L, backoff.next())
    }
}
