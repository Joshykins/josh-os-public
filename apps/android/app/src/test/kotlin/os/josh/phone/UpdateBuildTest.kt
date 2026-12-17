package os.josh.phone

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class UpdateBuildTest {
    private val hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    private val id = "os.josh.phone"
    private val build = UpdateBuild(12, "0.2.9", hash)

    @Test fun hashesInstalledBytesAndReportsOnlyBuildState() {
        val file = File.createTempFile("update", ".apk")
        try {
            file.writeText("abc")
            assertEquals(hash, UpdateBuild.digest(file))
        } finally { file.delete() }
        assertEquals(setOf("version", "code", "sha256", "automatic"), build.report(true).keys().asSequence().toSet())
    }

    @Test fun ignoresRollbackSameVersionAndUnsafeDownloadPaths() {
        val offer = build.report(false)
        assertEquals(build, UpdateBuild.newer(offer, 11))
        assertNull(UpdateBuild.newer(offer, 12))
        assertNull(UpdateBuild.newer(offer, 13))
        assertNull(UpdateBuild.newer(offer.put("sha256", "../unexpected"), 11))
        assertNull(UpdateBuild.newer(JSONObject(), 11))
    }

    @Test fun checksBothPackagesSignersAndVersionsAndExactBytes() {
        fun accepts(name: String = id, code: Long = 12, version: String = "0.2.9",
                    signer: ByteArray? = byteArrayOf(1), installed: Long = 11, sha: String = hash) =
            build.matches(name, id, installed, code, version, signer, byteArrayOf(1), sha)
        assertTrue(accepts())
        assertFalse(accepts(name = "$id.debug"))
        assertFalse(accepts(code = 13))
        assertFalse(accepts(version = "1.0.0"))
        assertFalse(accepts(signer = null))
        assertFalse(accepts(signer = byteArrayOf(2)))
        assertFalse(accepts(installed = 12))
        assertFalse(accepts(sha = "0".repeat(64)))
    }
}
