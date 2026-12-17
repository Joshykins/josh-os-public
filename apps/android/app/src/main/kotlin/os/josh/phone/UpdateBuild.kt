package os.josh.phone

import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

data class UpdateBuild(val code: Long, val version: String, val sha256: String) {
    fun report(automatic: Boolean): JSONObject = JSONObject()
        .put("code", code).put("version", version).put("sha256", sha256).put("automatic", automatic)

    fun matches(id: String, installedId: String, installedCode: Long, archiveCode: Long,
                archiveVersion: String?, signer: ByteArray?, installedSigner: ByteArray?, digest: String): Boolean =
        id == installedId && id == "os.josh.phone" && code > installedCode && archiveCode == code &&
            version == archiveVersion && signer != null && signer.contentEquals(installedSigner) && sha256 == digest

    companion object {
        fun newer(json: JSONObject, installed: Long): UpdateBuild? {
            val code = json.optLong("code")
            val version = json.optString("version")
            val hash = json.optString("sha256")
            if (code <= installed || !Regex("[a-f0-9]{64}").matches(hash) ||
                !Regex("""\d{1,4}\.\d{1,4}\.\d{1,4}""").matches(version)) return null
            return UpdateBuild(code, version, hash)
        }

        fun digest(file: File): String {
            val hash = MessageDigest.getInstance("SHA-256")
            file.inputStream().buffered().use { input ->
                val buffer = ByteArray(65536)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    hash.update(buffer, 0, count)
                }
            }
            return hash.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
