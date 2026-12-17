package os.josh.phone

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Telephony
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import android.util.Log

/**
 * Sends a text for a `sendText` command and learns how it went.
 *
 * A long text goes out in parts. Android reports on each part through a
 * broadcast; [TextSent] collects them, and the command is finished once
 * the last one is in. The parts are tracked on disk, so the outcome is
 * still learnt if the app is killed in between.
 */
object TextSender {
    /** Hands the text to the radio. Returns an error to report, or null when it is on its way. */
    fun send(parts: Parts, commandId: String, to: String, text: String): String? {
        val app = parts.app
        if (app.checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            return "The phone is not allowed to send texts."
        }
        if (to.isBlank() || text.isEmpty()) return "There was no number or nothing to say."

        val sms = smsManager(app) ?: return "This phone cannot send texts."
        val pieces = sms.divideMessage(text)
        parts.store.startSending(commandId, pieces.size)
        // Android copies what we send into the SMS store; this is how Texts knows not to report it.
        parts.store.rememberOwnText(parts.texts.normal(to), text, System.currentTimeMillis())

        val reports = ArrayList<PendingIntent>(pieces.size)
        for (part in pieces.indices) {
            // The address makes each part's intent its own; otherwise Android would reuse one for all.
            val intent = Intent(app, TextSent::class.java).setData(Uri.parse("joshos://sent/${Uri.encode(commandId)}/$part"))
            reports += PendingIntent.getBroadcast(app, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)
        }
        return try {
            sms.sendMultipartTextMessage(to, null, pieces, reports, null)
            null
        } catch (e: Exception) {
            Log.w(TAG, "text: ${e.javaClass.simpleName}")
            "The phone could not send it."
        }
    }

    internal fun smsManager(context: Context): SmsManager? {
        val manager = context.getSystemService(SmsManager::class.java) ?: return null
        // With two SIMs, use the one the user chose for texts rather than making Android ask.
        val sim = SubscriptionManager.getDefaultSmsSubscriptionId()
        return if (sim != SubscriptionManager.INVALID_SUBSCRIPTION_ID) manager.createForSubscriptionId(sim) else manager
    }

    /** Words for the result code Android gives each part. */
    fun errorFor(resultCode: Int): String? = when (resultCode) {
        Activity.RESULT_OK -> null
        SmsManager.RESULT_ERROR_RADIO_OFF -> "The phone is in airplane mode."
        SmsManager.RESULT_ERROR_NO_SERVICE -> "The phone has no signal."
        SmsManager.RESULT_ERROR_LIMIT_EXCEEDED -> "Android stopped it: too many texts in a short time."
        else -> "The phone could not send it (code $resultCode)."
    }
}

/** How one part of a text we sent went. Declared in the manifest so it is heard even after a restart. */
class TextSent : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val path = intent.data?.pathSegments ?: return
        val command = path.getOrNull(0) ?: return
        val part = path.getOrNull(1)?.toIntOrNull() ?: return
        val parts = Parts.of(context)
        val (ok, error) = parts.store.partSent(command, part, TextSender.errorFor(resultCode)) ?: return
        parts.store.settleCommand(command, ok, error)
        parts.bridge.nudge()
    }
}

/**
 * A text arrived. All this has to do is wake the app: the SMS app writes
 * the message into the store a moment later, and [Texts] reads it there.
 */
class TextArrived : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val texts = Parts.of(context).texts
        texts.start()
        texts.scanSoon()
    }
}
