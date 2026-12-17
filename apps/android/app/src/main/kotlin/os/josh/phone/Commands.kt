package os.josh.phone

import android.app.ActivityOptions
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.Log
import org.json.JSONObject

/**
 * Carries out what the server asks for — reply, dismiss, alert, send a
 * text — each command once and only once.
 *
 * The server hands a command over again if it hears nothing for a
 * minute, with the same id. So every id is written down before anything
 * is done; a known id is never acted on again, only answered again.
 */
class Commands(private val parts: Parts) {
    private val store = parts.store

    /** What a command came to. Null error means it worked. */
    private class Outcome(val ok: Boolean, val error: String? = null)

    private fun failed(why: String) = Outcome(false, why)
    private val done = Outcome(true)

    fun handle(command: JSONObject) {
        val id = command.optString("id").takeIf { it.isNotEmpty() } ?: return
        val now = System.currentTimeMillis()
        when (store.seeCommand(id, now)) {
            // Already answered; Store has queued the same answer to go out again.
            Store.Seen.DONE -> return
            Store.Seen.BUSY -> {
                // Still waiting on the radio, usually. If it has been minutes, the app was
                // killed mid-way and will never know: say so rather than leave it "sending" for ever.
                if (now - store.commandSeenAt(id) > LOST_AFTER_MS) {
                    store.settleCommand(id, false, if (command.optString("type") == "sendRcs")
                        "RCS unconfirmed. Check Google Messages before retrying."
                    else "The phone lost track of this one. Check whether it went before trying again.")
                }
                return
            }
            Store.Seen.NEW -> Unit
        }

        val type = command.optString("type")
        val outcome: Outcome? = try {
            if ((type == "sendText" || type == "sendPicture") &&
                parts.google.route(parts.texts.normal(command.optString("to"))) != null) {
                failed("RCS is selected. Refresh before sending.")
            } else when (type) {
                "sendRcs" -> parts.google.send(command)?.let { failed(it) } ?: done
                "alert" -> alert(command)
                "reply" -> reply(text(command, "phoneKey"), text(command, "text"))
                "dismiss" -> dismiss(command)
                "sendPicture" -> Pictures.send(parts, id, command)?.let { failed(it) }
                "sendText" -> sendText(id, text(command, "to"), text(command, "text"))
                // A newer server than this app. Answer, or it would be asked every minute for ever.
                else -> failed("This version of the phone app does not know \"$type\".")
            }
        } catch (e: Exception) {
            Log.w(TAG, "command $type: ${e.javaClass.simpleName}")
            failed(if (type == "sendRcs") "RCS unconfirmed. Check Google Messages before retrying." else "The phone could not do it.")
        }
        Log.i(TAG, "command $type: ${if (outcome == null) "started" else if (outcome.ok) "done" else "failed"}")
        // Null: a text is on its way, and TextSent finishes the command when the radio answers.
        outcome?.let { store.settleCommand(id, it.ok, it.error) }
    }

    private fun alert(command: JSONObject): Outcome =
        if (Alerts.show(parts.app, command)) done else failed("Notifications are switched off for josh-os on the phone.")

    /** Types the approved words into the notification's own reply box and presses send. */
    private fun reply(key: String?, words: String?): Outcome {
        if (key == null || words.isNullOrEmpty()) return failed("There was nothing to reply to, or nothing to say.")
        val watcher = Watcher.live ?: return failed("Notification access is switched off on the phone.")
        val sbn = watcher.showing(key).firstOrNull() ?: return failed("The notification is gone.")
        val action = NotificationReader.replyAction(sbn.notification) ?: return failed("That notification has no reply box.")
        val box = action.remoteInputs.first { it.allowFreeFormInput }

        val filled = Intent()
        RemoteInput.addResultsToIntent(action.remoteInputs, filled, Bundle().apply { putCharSequence(box.resultKey, words) })
        RemoteInput.setResultsSource(filled, RemoteInput.SOURCE_FREE_FORM_INPUT)
        return try {
            action.actionIntent.send(parts.app, 0, filled, null, null, null, startOptions())
            done
        } catch (e: PendingIntent.CanceledException) {
            failed("The app took its reply box away.")
        }
    }

    private fun dismiss(command: JSONObject): Outcome {
        // The alert we raised for this item has done its job too.
        text(command, "inboxId")?.let { Alerts.clear(parts.app, it) }
        val key = text(command, "phoneKey") ?: return done
        val watcher = Watcher.live ?: return failed("Notification access is switched off on the phone.")
        // Already gone counts as done; Android says nothing either way.
        return if (watcher.clear(key)) done else failed("Android would not clear it.")
    }

    private fun sendText(id: String, to: String?, words: String?): Outcome? {
        val error = TextSender.send(parts, id, to.orEmpty(), words.orEmpty())
        return if (error == null) null else failed(error)
    }

    /** A field that is missing, null or empty reads as null. */
    private fun text(command: JSONObject, name: String): String? =
        if (command.isNull(name)) null else command.optString(name).takeIf { it.isNotEmpty() }

    companion object {
        private const val LOST_AFTER_MS = 3 * 60_000L

        /**
         * Android 14 and later only let a PendingIntent open a screen from
         * the background when the sender says it may. Most reply actions
         * are not screens, but some are.
         */
        fun startOptions(): Bundle? =
            if (Build.VERSION.SDK_INT >= 34) {
                ActivityOptions.makeBasic()
                    .setPendingIntentBackgroundActivityStartMode(ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED)
                    .toBundle()
            } else {
                null
            }
    }
}
