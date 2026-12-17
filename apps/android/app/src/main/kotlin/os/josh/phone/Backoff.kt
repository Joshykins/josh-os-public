package os.josh.phone

/**
 * How long to wait before trying the server again: 1 s, then double, up
 * to 60 s (docs/phone.md). Any answer from the server resets it.
 */
class Backoff(private val first: Long = 1_000, private val longest: Long = 60_000) {
    private var next = first

    /** The wait to use now, in milliseconds; the one after it is twice as long. */
    fun next(): Long {
        val wait = next
        next = (next * 2).coerceAtMost(longest)
        return wait
    }

    fun reset() {
        next = first
    }
}
