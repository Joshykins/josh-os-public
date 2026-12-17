package os.josh.phone

import android.app.Notification
import android.app.Person
import android.content.Context
import android.content.res.Resources
import android.service.notification.NotificationListenerService.Ranking
import android.service.notification.StatusBarNotification

/**
 * Reads one Android notification into the two things the app needs: the
 * facts the privacy filter judges, and the event the server would get.
 * The table of which field comes from where is in docs/phone.md.
 */
object NotificationReader {

    class Reading(
        val candidate: Privacy.Candidate,
        val event: PhoneEvent,
        /** The newest message is the user's own: the app showing a reply back, not news. */
        val ownEcho: Boolean,
        /** The newest message's words alone, to match against the SMS store. */
        val newestWords: String,
        val directNumber: String?,
    )

    fun read(context: Context, sbn: StatusBarNotification, ranking: Ranking?): Reading {
        val n = sbn.notification
        val extras = n.extras
        val pkg = sbn.packageName

        @Suppress("DEPRECATION") // The typed getters misbehave on Android 13; the plain ones work everywhere.
        val messages = extras.getParcelableArray(Notification.EXTRA_MESSAGES)
            ?.let { Notification.MessagingStyle.Message.getMessagesFromBundleArray(it) }
            .orEmpty()
        @Suppress("DEPRECATION")
        val user = extras.getParcelable<Person>(Notification.EXTRA_MESSAGING_PERSON)
        val newest = messages.lastOrNull()
        val isChat = newest != null
        val isGroup = extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION)
        val isMine = { person: Person? -> person == null || samePerson(person, user) }

        val conversation = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.takeIf { it.isNotBlank() }
        val title = conversation ?: extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()

        val text = if (isChat) {
            // The unread messages, oldest first, one per line. In a group, who said each.
            // Whatever came before the user's last own message has been answered already.
            val unread = messages.drop(messages.indexOfLast { isMine(it.senderPerson) } + 1)
            unread.joinToString("\n") { message ->
                val words = message.text?.toString().orEmpty()
                val who = message.senderPerson?.name
                if (isGroup && who != null) "$who: $words" else words
            }
        } else {
            (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()
                // Inbox-style notifications (three new emails) keep their words in lines instead.
                ?: extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.joinToString("\n")
        }

        val label = appLabel(context, pkg)
        val candidate = Privacy.Candidate(
            pkg = pkg,
            appLabel = label,
            title = title,
            text = text,
            category = n.category,
            secret = n.visibility == Notification.VISIBILITY_SECRET ||
                ranking?.lockscreenVisibilityOverride == Notification.VISIBILITY_SECRET ||
                ranking?.channel?.lockscreenVisibility == Notification.VISIBILITY_SECRET,
            redacted = isRedacted(title) || isRedacted(text),
            groupSummary = n.flags and Notification.FLAG_GROUP_SUMMARY != 0,
            ongoing = sbn.isOngoing,
            foregroundService = n.flags and Notification.FLAG_FOREGROUND_SERVICE != 0,
            mediaOrProgress = extras.containsKey(Notification.EXTRA_MEDIA_SESSION) ||
                extras.getInt(Notification.EXTRA_PROGRESS_MAX) > 0 ||
                extras.getBoolean(Notification.EXTRA_PROGRESS_INDETERMINATE),
        )

        val event = PhoneEvent(
            kind = PhoneEvent.NOTIFICATION,
            key = sbn.key,
            at = newest?.timestamp?.takeIf { it > 0 } ?: sbn.postTime,
            app = pkg,
            appName = label,
            sender = newest?.senderPerson?.name?.toString(),
            // Only conversations have a thread: the app's own id for the chat, else its name.
            thread = if (isChat) n.shortcutId?.takeIf { it.isNotBlank() } ?: title else null,
            title = title,
            text = text,
            canReply = replyAction(n) != null,
        )
        return Reading(
            candidate = candidate,
            event = event,
            directNumber = newest?.senderPerson?.uri?.takeIf { !isGroup && it.startsWith("tel:") }?.removePrefix("tel:"),
            ownEcho = isChat && isMine(newest?.senderPerson),
            newestWords = newest?.text?.toString() ?: text.orEmpty(),
        )
    }

    /** The action with a box to type into, if the notification offers one (on the phone or for a watch). */
    fun replyAction(n: Notification): Notification.Action? {
        val all = n.actions.orEmpty().asSequence() + Notification.WearableExtender(n).actions.asSequence()
        return all.firstOrNull { action -> action.remoteInputs?.any { it.allowFreeFormInput } == true && action.actionIntent != null }
    }

    private fun samePerson(a: Person, b: Person?): Boolean {
        if (b == null) return false
        if (a == b) return true
        if (a.key != null && a.key == b.key) return true
        return a.key == null && b.key == null && a.name != null && a.name.toString() == b.name?.toString()
    }

    private fun appLabel(context: Context, pkg: String): String? = try {
        val pm = context.packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
    } catch (e: Exception) {
        null
    }

    /**
     * Android 15 and later blank one-time codes before a listener sees
     * them, leaving a stock sentence in place of the words. Passing that
     * sentence on would be a "something was hidden" report, which the
     * privacy rule forbids, so such a notification is dropped whole.
     */
    private fun isRedacted(words: String?): Boolean {
        if (words.isNullOrBlank()) return false
        return REDACTION_NOTICES.any { it.isNotEmpty() && words.contains(it) }
    }

    private val REDACTION_NOTICES: List<String> by lazy {
        // The sentence in the phone's language, and in English in case the lookup fails.
        val system = Resources.getSystem()
        val local = try {
            system.getString(system.getIdentifier("redacted_notification_message", "string", "android"))
        } catch (e: Exception) {
            ""
        }
        listOf(local, "Sensitive notification content hidden")
    }
}
