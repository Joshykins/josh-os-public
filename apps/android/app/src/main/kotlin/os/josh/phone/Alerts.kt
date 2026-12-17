package os.josh.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONObject

/**
 * The one time this app makes noise: an `alert` command, sent when an AI
 * judged something urgent. It shows a notification of our own with sound
 * and vibration. Everything else the app does is silent.
 */
object Alerts {
    private const val CHANNEL = "urgent"
    const val EXTRA_KEY = "phoneKey"
    const val EXTRA_ITEM = "inboxId"

    /** Shows the alert. False when Android will not let us (notifications switched off). */
    fun show(context: Context, command: JSONObject): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return false
        if (!manager.areNotificationsEnabled()) return false
        // Making a channel that exists changes nothing, so this is safe every time.
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "Urgent", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Only what an AI judged cannot wait."
                enableVibration(true)
            },
        )
        if (manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) return false

        val item = text(command, "inboxId")
        val key = text(command, "phoneKey")
        val words = text(command, "text").orEmpty()
        // The tap goes to AlertTap, which decides then (not now) where it should lead.
        val tap = Intent(context, AlertTap::class.java)
            .setData(Uri.parse("joshos://alert/${Uri.encode(item ?: command.optString("id"))}"))
            .putExtra(EXTRA_KEY, key)
            .putExtra(EXTRA_ITEM, item)
        val notification = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_alert)
            .setContentTitle(text(command, "title") ?: "josh-os")
            .setContentText(words)
            .setStyle(Notification.BigTextStyle().bigText(words))
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setShowWhen(true)
            .setContentIntent(PendingIntent.getActivity(context, 0, tap, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .build()
        // One alert per inbox item: a second one for the same item replaces the first.
        manager.notify(item ?: command.optString("id"), 1, notification)
        return true
    }

    /** Takes down the alert for an item that has since been dealt with. */
    fun clear(context: Context, item: String) {
        context.getSystemService(NotificationManager::class.java)?.cancel(item, 1)
    }

    private fun text(command: JSONObject, name: String): String? =
        if (command.isNull(name)) null else command.optString(name).takeIf { it.isNotEmpty() }
}
