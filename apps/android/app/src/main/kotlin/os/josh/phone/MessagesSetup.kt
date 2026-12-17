package os.josh.phone

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Color
import android.os.Bundle
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.text.InputType
import android.view.View
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.concurrent.thread

/** Google handles account sign-in in its own app and browser. */
class MessagesSetup : Activity() {
    private val parts by lazy { Parts.of(this) }
    private val google by lazy { parts.google }
    private lateinit var panel: LinearLayout

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (24 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad * 2, pad, pad * 2)
        }
        setContentView(ScrollView(this).apply { addView(panel) })
        show()
    }

    private fun label(value: String, size: Float = 16f) {
        panel.addView(TextView(this).apply {
            text = value
            textSize = size
            setTextColor(Color.WHITE)
            setPadding(0, 16, 0, 24)
        })
    }

    private fun button(value: String, action: () -> Unit) {
        panel.addView(Button(this).apply {
            text = value
            isAllCaps = false
            setOnClickListener { action() }
        })
    }

    private fun message(text: String) {
        panel.removeAllViews()
        label("Google Messages", 26f)
        label(text)
    }

    private fun work(text: String, action: () -> String) {
        message(text)
        thread(name = "messages-setup") {
            val result = try { action() } catch (_: Exception) {
                "Couldn’t connect. Check your phone, Google sign-in and connection."
            }
            runOnUiThread { if (!isDestroyed && !isFinishing) show(result) }
        }
    }

    private fun show(feedback: String = "") {
        if (parts.pairing.token() == null && !google.paired()) {
            message("Open Josh OS and sign in first.")
        } else if (!google.paired()) {
            message(feedback.ifEmpty { "Connect your private bridge" })
            label("First pair Google Messages on your bridge. Enter its address and one-time Josh OS code here. Never enter a Google password.")
            val address = EditText(this).apply {
                hint = "https://messages.example.com"
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
                isSingleLine = true
            }
            val code = EditText(this).apply {
                hint = "One-time bridge code"
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
                isSaveEnabled = false
                isSingleLine = true
            }
            panel.addView(address)
            panel.addView(code)
            label("Connect to sync recent history for saved one-to-one RCS contacts and use RCS for future replies. You can exclude individual contacts later.")
            button("Connect and sync") {
                val origin = address.text.toString()
                val value = code.text.toString()
                code.text.clear()
                work("Checking your bridge…") { google.link(origin, value) }
            }
        } else if (!google.available()) {
            message("The existing direct link is paused. Forget the link to restore SMS/MMS for selected chats.")
        } else if (parts.pairing.token() == null) {
            message("Open Josh OS and sign in first.")
        } else {
            message(feedback.ifEmpty { google.status })
            label("Selected chats sync through Google Messages. Josh OS requests RCS only. Other numbers still use SMS and MMS.")
            if (google.automatic()) {
                button("Stop adding RCS chats automatically") {
                    work("Updating…") { google.automatic(false); "Existing chats stay linked." }
                }
            } else {
                button("Automatically add saved RCS chats") {
                    AlertDialog.Builder(this)
                        .setMessage("Sync recent messages for saved one-to-one RCS contacts and use RCS for future replies? Chats you switched back to SMS stay excluded.")
                        .setPositiveButton("Enable") { _, _ -> work("Updating…") {
                            google.automatic(true)
                            "Checking for saved RCS chats in the background."
                        } }.setNegativeButton("Cancel", null).show()
                }
            }
            for (number in google.selected()) {
                button("Switch $number back to SMS/MMS") {
                    work("Updating…") { google.select(number, null); "SMS/MMS restored for $number." }
                }
            }
            button("Choose a saved RCS contact") {
                work("Checking recent conversations…") {
                    val choices = google.choices().filter { google.route(it.number) == null }
                    if (choices.isEmpty()) "No other direct RCS chats matched saved contacts."
                    else {
                        runOnUiThread {
                            if (!isDestroyed && !isFinishing) AlertDialog.Builder(this)
                                .setTitle("Sync history and send via RCS")
                                .setItems(choices.map { it.name + "\n" + it.number }.toTypedArray()) { _, index ->
                                    val item = choices[index]
                                    work("Verifying and importing recent history…") {
                                        google.select(item.number, item.chat)
                                        "RCS selected for ${item.number}. Refresh Texts to see the new route."
                                    }
                                }.setNegativeButton("Cancel", null).show()
                        }
                        "Select a conversation."
                    }
                }
            }
        }
        if (google.paired()) {
            button("Forget link on this phone") {
                AlertDialog.Builder(this).setMessage("Restore SMS/MMS and remove the local session? Synced history remains. To disconnect Google too, remove the bridge in Google Messages → Device pairing.")
                    .setPositiveButton("Forget") { _, _ -> work("Removing…") { if (google.unlink()) "Link removed." else "Link removed here. Revoke this phone on the bridge as well." } }
                    .setNegativeButton("Cancel", null).show()
            }
        }
        button("Back to Josh OS") { finish() }
    }

    companion object {
        const val ACTION = "os.josh.phone.MESSAGES_SETUP"
    }
}
