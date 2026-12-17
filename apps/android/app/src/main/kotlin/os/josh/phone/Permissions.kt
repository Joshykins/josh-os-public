package os.josh.phone

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings

/**
 * The few things Android will not let an app have without the user
 * saying yes. Each is one button on the first-run screen; a button goes
 * away once its thing is granted, and the screen with the last of them.
 */
enum class Need(val button: String, val why: String) {
    NOTIFICATIONS("Let josh-os see notifications", "So they can land in your inbox."),
    TEXTS("Let josh-os read and send texts", "Send texts and pictures from this phone. Allow contacts to sync names and numbers to Josh OS."),
    ALERTS("Let josh-os alert you", "It stays silent except for the rare thing that cannot wait."),
    BACKGROUND("Let josh-os stay connected", "Otherwise Android cuts it off while the phone sleeps, and an urgent alert waits."),
}

object Permissions {
    private val SMS = arrayOf(Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS, Manifest.permission.SEND_SMS)
    private const val REQUEST = 7

    fun missing(context: Context): List<Need> = Need.entries.filterNot { granted(context, it) }

    private fun granted(context: Context, need: Need): Boolean = when (need) {
        Need.NOTIFICATIONS ->
            context.getSystemService(NotificationManager::class.java).isNotificationListenerAccessGranted(Watcher.component(context))
        Need.TEXTS -> SMS.all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
        Need.ALERTS -> context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        Need.BACKGROUND -> context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)
    }

    /** Opens the system prompt or settings page for one need. */
    fun ask(activity: Activity, need: Need) {
        when (need) {
            Need.NOTIFICATIONS -> open(
                activity,
                // Straight to this app's own switch, or the list of apps if that page is missing.
                Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
                    .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, Watcher.component(activity).flattenToString()),
                Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS),
            )
            // Contacts ride along with texts: it syncs names and numbers, and saying no is fine.
            Need.TEXTS -> activity.requestPermissions(SMS + Manifest.permission.READ_CONTACTS, REQUEST)
            Need.ALERTS -> activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST)
            Need.BACKGROUND -> open(
                activity,
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${activity.packageName}")),
                Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
            )
        }
    }

    /**
     * After the user answered a prompt. Android stops showing a prompt
     * once it has been refused twice; the button would then do nothing,
     * so it opens the app's settings page instead.
     */
    fun answered(activity: Activity, requestCode: Int, permissions: Array<out String>, results: IntArray) {
        if (requestCode != REQUEST) return
        val refusedForGood = permissions.indices.any { i ->
            results.getOrNull(i) != PackageManager.PERMISSION_GRANTED &&
                permissions[i] != Manifest.permission.READ_CONTACTS &&
                !activity.shouldShowRequestPermissionRationale(permissions[i])
        }
        if (refusedForGood) {
            open(activity, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")))
        }
    }

    private fun open(activity: Activity, vararg choices: Intent) {
        for (intent in choices) {
            try {
                activity.startActivity(intent)
                return
            } catch (e: Exception) {
                // That page does not exist on this phone; try the next.
            }
        }
    }
}
