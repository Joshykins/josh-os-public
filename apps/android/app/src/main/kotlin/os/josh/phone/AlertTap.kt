package os.josh.phone

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * Where a tap on the urgent alert lands. It has no screen of its own:
 * if the notification the alert was about is still showing, it opens
 * that (the chat itself); otherwise it opens the item in josh-os.
 *
 * An activity rather than a receiver because Android only lets a
 * notification tap open a screen directly, not by way of the background.
 */
class AlertTap : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val key = intent.getStringExtra(Alerts.EXTRA_KEY)
        val item = intent.getStringExtra(Alerts.EXTRA_ITEM)

        val original = key?.let { Watcher.live?.showing(it)?.firstOrNull()?.notification?.contentIntent }
        val opened = original != null && try {
            original.send(this, 0, null, null, null, null, Commands.startOptions())
            true
        } catch (e: Exception) {
            false
        }
        if (!opened) {
            startActivity(
                Intent(this, MainActivity::class.java)
                    .putExtra(Alerts.EXTRA_ITEM, item)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
        }
        finish()
    }
}
