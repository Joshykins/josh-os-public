package os.josh.phone

import org.junit.Assert.*
import org.junit.Test

class BeeperMatchTest {
    private val msg = BeeperMatch.Message("m", 300000, false, "m.text", "hi there", "❤️|me|1|1,👍|peer|0|2")
    private val key = BeeperMatch.sha("""salt[5,"in","hi there",""]""")
    @Test fun matchesBothDirectionsAndRemovals() {
        fun row(m: BeeperMatch.Message) = BeeperMatch.snapshot(listOf(m), "salt", listOf(key)).getJSONArray("rows").getJSONObject(0)
        assertEquals("❤️", row(msg).getString("mine"))
        assertEquals("👍", row(msg).getString("theirs"))
        assertFalse(row(msg.copy(reactions = "")).has("mine"))
        assertFalse(row(msg).toString().contains("hi there"))
        assertFalse(row(msg).toString().contains("peer"))
    }
    @Test fun matchesImagesButRejectsCodesAndAmbiguousBadges() {
        val image = msg.copy(id = "photo", type = "m.image", text = "", out = true)
        val code = msg.copy(id = "code", text = "Login code 458723")
        val keys = listOf(key, BeeperMatch.sha("""salt[5,"out","","[Picture]"]"""), BeeperMatch.sha("""salt[5,"in","Login code 458723",""]"""))
        val result = BeeperMatch.snapshot(listOf(image, code, msg.copy(reactions = "bad")), "salt", keys)
        assertEquals(1, result.getJSONArray("rows").length())
        assertEquals(1, result.getJSONArray("rows").getJSONObject(0).getInt("index"))
        assertFalse(result.getBoolean("complete"))
        assertFalse(result.toString().contains("458723"))
    }
    @Test fun restrictsRoomsToExistingContacts() {
        val contact = BeeperMatch.sha("salttel:2025550123")
        assertEquals(contact, BeeperMatch.alias("salt", "r", "+1 (202) 555-0123", setOf(contact)))
        assertNull(BeeperMatch.alias("salt", "r", "Unknown", setOf(contact)))
        val known = BeeperMatch.sha("saltroom:" + BeeperMatch.id("r"))
        assertEquals(known, BeeperMatch.alias("salt", "r", "Renamed", setOf(known)))
    }
}
