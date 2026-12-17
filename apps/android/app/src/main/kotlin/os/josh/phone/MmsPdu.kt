package os.josh.phone

import java.io.ByteArrayOutputStream
import java.util.UUID

/** The small subset of OMA MMS Encapsulation / WSP needed for one JPEG and optional caption. */
object MmsPdu {
    private class Writer : ByteArrayOutputStream() {
        fun octets(vararg bytes: Int) = bytes.forEach { write(it) }
        fun string(value: String) {
            write(value.toByteArray())
            write(0)
        }

        // WSP uintvar integers have the high group first and seven bits per byte.
        fun uint(value: Int) {
            var shift = 28
            while (shift > 0 && value ushr shift == 0) shift -= 7
            while (shift > 0) {
                write(0x80 or ((value ushr shift) and 0x7f))
                shift -= 7
            }
            write(value and 0x7f)
        }

        fun value(block: Writer.() -> Unit) {
            val bytes = Writer().apply(block)
            if (bytes.size() < 31) write(bytes.size()) else {
                write(31)
                uint(bytes.size())
            }
            bytes.writeTo(this)
        }

        fun part(name: String, type: String, data: ByteArray) {
            val header = Writer().apply {
                value {
                    string(type)
                    write(0x85) // Name
                    string(name)
                    if (type == "text/plain") octets(0x81, 0xea) // Charset UTF-8
                }
                octets(0xc0, 0x22) // Content-ID, quoted string
                string("<$name>")
                write(0x8e) // Content-Location
                string(name)
            }
            uint(header.size())
            uint(data.size)
            header.writeTo(this)
            write(data)
        }
    }

    fun compose(to: String, jpeg: ByteArray, caption: String): ByteArray {
        require(Regex("""\+?[0-9]{3,20}""").matches(to))
        require(jpeg.isNotEmpty() && jpeg.size <= 280_000)
        val text = if (caption.isEmpty()) "" else """<text src="text.txt" region="Text"/>"""
        val smil = """<smil><head><layout><root-layout width="100%" height="100%"/><region id="Image" top="0" left="0" width="100%" height="80%" fit="meet"/><region id="Text" top="80%" left="0" width="100%" height="20%"/></layout></head><body><par dur="5000ms"><img src="image.jpg" region="Image"/>$text</par></body></smil>"""
        return Writer().apply {
            octets(0x8c, 0x80, 0x98) // M-Send.req, Transaction-ID
            string("T" + UUID.randomUUID().toString().replace("-", "").take(16))
            octets(0x8d, 0x92, 0x89, 1, 0x81) // MMS 1.2, insert sender address
            write(0x97) // To
            value {
                write(0xea)
                string("$to/TYPE=PLMN")
            }
            write(0x84) // Content-Type
            value {
                octets(0xb3, 0x8a) // multipart.related, Start
                string("<presentation.smil>")
                write(0x89) // Type
                string("application/smil")
            }
            uint(if (caption.isEmpty()) 2 else 3)
            part("presentation.smil", "application/smil", smil.toByteArray())
            part("image.jpg", "image/jpeg", jpeg)
            if (caption.isNotEmpty()) part("text.txt", "text/plain", caption.toByteArray())
        }.toByteArray()
    }
}
