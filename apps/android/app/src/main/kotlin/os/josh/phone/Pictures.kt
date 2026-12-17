package os.josh.phone

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.telephony.SmsManager
import android.util.Base64
import org.json.JSONObject
import java.io.File

object Pictures {
    fun send(parts: Parts, id: String, command: JSONObject): String? {
        val app = parts.app
        val sms = TextSender.smsManager(app) ?: return "This phone cannot send pictures."
        val to = command.optString("to")
        if (!Regex("""\+?[0-9]{3,20}""").matches(to)) return "Choose a phone number for this picture."
        if (command.isNull("jpeg")) return "The picture is missing. Attach it again."
        val jpeg = Base64.decode(command.getString("jpeg"), Base64.DEFAULT)
        val pdu = MmsPdu.compose(to, jpeg, command.getString("text"))
        val limit = sms.carrierConfigValues.getInt(SmsManager.MMS_CONFIG_MAX_MESSAGE_SIZE, 300_000)
        if (pdu.size > limit) return "This picture exceeds your carrier’s MMS limit. Try a smaller crop."
        val file = messageFile(app, id)
        file.parentFile?.mkdirs()
        file.parentFile?.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86_400_000 }?.forEach { it.delete() }
        val uri = Uri.Builder().scheme("content").authority("${app.packageName}.pictures").appendPath(id).build()
        val result = PendingIntent.getBroadcast(app, 0, Intent(app, PictureSent::class.java).setData(uri),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)
        return try {
            file.writeBytes(pdu)
            sms.sendMultimediaMessage(app, uri, null, null, result)
            null
        } catch (e: Exception) {
            file.delete()
            "Android couldn’t start the MMS. Check SMS permission and mobile data."
        }
    }

    fun messageFile(context: Context, id: String): File {
        require(Regex("[a-zA-Z0-9_-]{1,128}").matches(id))
        return File(context.cacheDir, "mms/$id")
    }
}

/** Android grants the carrier service temporary read access to just this command's PDU. */
class PictureProvider : ContentProvider() {
    override fun onCreate() = true
    override fun getType(uri: Uri) = "application/vnd.wap.mms-message"
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        require(mode == "r")
        return ParcelFileDescriptor.open(Pictures.messageFile(requireNotNull(context), uri.pathSegments.single()),
            ParcelFileDescriptor.MODE_READ_ONLY)
    }
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, args: Array<out String>?, order: String?) = null
    override fun insert(uri: Uri, values: ContentValues?) = null
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?) = 0
    override fun delete(uri: Uri, selection: String?, args: Array<out String>?) = 0
}

class PictureSent : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.data?.lastPathSegment ?: return
        Pictures.messageFile(context, id).delete()
        val error = when (resultCode) {
            Activity.RESULT_OK -> null
            SmsManager.MMS_ERROR_DATA_DISABLED, SmsManager.MMS_ERROR_NO_DATA_NETWORK,
            SmsManager.MMS_ERROR_UNABLE_CONNECT_MMS -> "Check mobile data on your phone and retry."
            SmsManager.MMS_ERROR_MMS_DISABLED_BY_CARRIER -> "Your carrier has disabled MMS."
            else -> "The phone couldn’t send the picture (MMS error $resultCode)."
        }
        val parts = Parts.of(context)
        parts.store.settleCommand(id, error == null, error)
        parts.bridge.start()
        parts.bridge.nudge()
    }
}
