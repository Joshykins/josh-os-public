package os.josh.phone

import android.app.Activity
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.content.res.Configuration
import android.graphics.Insets
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.webkit.CookieManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

/**
 * The only screen: Kaizen in a WebView, edge to edge. The one native
 * thing it can show instead is the first-run list of permissions, and
 * only while something on it is still missing.
 */
class MainActivity : Activity() {
    private lateinit var root: FrameLayout
    private var shell: Shell? = null
    private var asking: View? = null

    /** An inbox item to open, from a tap on the urgent alert. */
    private var itemToOpen: String? = null

    /** Where the page was, when Android killed the app in the background and is now bringing it back. */
    private var restoredUrl: String? = null

    /**
     * Sides (top, right, bottom, left) where this phone's WebView does not
     * tell the page about the system bars. There the WebView is kept
     * clear of the bar instead of running under it.
     */
    private val keepClear = BooleanArray(4)

    private val goBack = OnBackInvokedCallback { shell?.view?.goBack() }
    private var handlesBack = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // The page draws under the status and navigation bars; its own CSS keeps clear of them.
        window.setDecorFitsSystemWindows(false)
        root = FrameLayout(this).apply { setBackgroundColor(getColor(R.color.night)) }
        root.setOnApplyWindowInsetsListener(::fitKeyboard)
        setContentView(root)

        val shortcut = ShortcutInfo.Builder(this, "google-messages")
            .setShortLabel("Google Messages")
            .setIntent(Intent(this, MainActivity::class.java).setAction(MessagesSetup.ACTION))
            .build()
        val shortcuts = getSystemService(ShortcutManager::class.java)
        if (shortcuts != null) kotlin.concurrent.thread(name = "messages-shortcut") {
            shortcuts.addDynamicShortcuts(listOf(shortcut))
        }
        if (savedInstanceState == null) openMessagesSetup(intent)
        restoredUrl = savedInstanceState?.getString(STATE_URL)
        itemToOpen = intent.getStringExtra(Alerts.EXTRA_ITEM)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // Turning the phone moves the bars to other sides: forget what was decided and ask the page again.
        keepClear.fill(false)
        root.requestApplyInsets()
        shell?.checkSafeAreas()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        openMessagesSetup(intent)
        itemToOpen = intent.getStringExtra(Alerts.EXTRA_ITEM)
    }

    private fun openMessagesSetup(intent: Intent) {
        if (intent.action != MessagesSetup.ACTION) return
        intent.action = Intent.ACTION_MAIN
        startActivity(Intent(this, MessagesSetup::class.java))
    }

    override fun onResume() {
        super.onResume()
        Parts.of(this).updates.foreground = true
        Parts.of(this).updates.checkSoon(force = true)
        Parts.of(this).contacts.refresh()
        // Coming back from a settings page is how a permission gets granted, so look again each time.
        refresh()
        if (asking == null) Parts.of(this).beeper.requestOnce(this)
        shell?.view?.onResume()
    }

    override fun onWindowFocusChanged(focused: Boolean) {
        super.onWindowFocusChanged(focused)
        if (!focused || asking != null || BuildConfig.DEBUG) return
        // Wait for Android's first-run permission prompts to finish.
        root.postDelayed({
            if (!isDestroyed && !isFinishing && hasWindowFocus() && asking == null) {
                val explicit = intent.action == PhoneUpdates.SETTINGS
                if (explicit) intent.action = Intent.ACTION_MAIN
                Parts.of(this).updates.offerSetup(this, explicit)
            }
        }, 500)
    }

    override fun onPause() {
        shell?.view?.onPause()
        // Write the sign-in cookie to disk now; Android may kill the app without warning after this.
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onStop() {
        super.onStop()
        Parts.of(this).updates.backgrounded()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        shell?.url?.let { outState.putString(STATE_URL, it) }
    }

    override fun onDestroy() {
        setHandlesBack(false)
        shell?.destroy()
        shell = null
        super.onDestroy()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (requestCode == RECORD_VOICE) {
            shell?.microphoneAnswered(grantResults)
            return
        }
        if (requestCode == BeeperReader.REQUEST) Parts.of(this).beeper.refresh(true)
        Permissions.answered(this, requestCode, permissions, grantResults)
        refresh()
        if (asking == null) Parts.of(this).beeper.requestOnce(this)
    }

    @Deprecated("The replacement needs a library; this app has none.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        when (requestCode) {
            PICK_FILES -> shell?.filesChosen(resultCode, data)
            SAVE_MEDIA -> shell?.saveMedia(if (resultCode == RESULT_OK) data?.data else null)
        }
    }

    // --- what is on screen ----------------------------------------------------------------

    /** Shows the permission list while anything is missing, Kaizen otherwise. */
    private fun refresh() {
        val missing = Permissions.missing(this)
        asking?.let(root::removeView)
        asking = null
        if (missing.isNotEmpty()) {
            shell?.view?.visibility = View.GONE
            setHandlesBack(false)
            asking = permissionList(missing).also(root::addView)
            return
        }

        val parts = Parts.of(this)
        parts.texts.start()
        // Android sometimes leaves a listener unbound after an update or a crash; ask for it back.
        if (Watcher.live == null) NotificationListenerService.requestRebind(Watcher.component(this))

        val current = shell ?: buildShell()
        current.view.visibility = View.VISIBLE
        itemToOpen?.let(current::openItem)
        itemToOpen = null
        backChanged()
        // The page may have signed in since we last looked.
        parts.bridge.nudge()
    }

    private fun buildShell(): Shell {
        val made = Shell(this)
        shell = made
        root.addView(made.view, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        val item = itemToOpen
        itemToOpen = null
        if (item != null) made.openItem(item) else made.load(restoredUrl)
        restoredUrl = null
        return made
    }

    /** The page's process died. A WebView cannot recover from that, so make a new one where it was. */
    fun rebuildShell() {
        restoredUrl = shell?.url
        shell?.destroy()
        shell = null
        if (!isFinishing && !isDestroyed && asking == null) buildShell()
    }

    /**
     * Back goes back in the page while the page has somewhere to go. When
     * it has not, we step aside so Android does its own thing (and shows
     * its own back-to-home animation).
     */
    fun backChanged() = setHandlesBack(asking == null && shell?.view?.canGoBack() == true)

    private fun setHandlesBack(wanted: Boolean) {
        if (wanted == handlesBack) return
        handlesBack = wanted
        if (wanted) onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, goBack)
        else onBackInvokedDispatcher.unregisterOnBackInvokedCallback(goBack)
    }

    /**
     * Edge to edge means Android no longer shrinks the window for the
     * keyboard, so we do: the WebView ends where the keyboard begins.
     * The page then sees a smaller viewport, which is what its
     * `visualViewport` code expects.
     *
     * The status and navigation bars are the page's to keep clear of
     * (CSS safe areas), except on the sides in [keepClear].
     */
    private fun fitKeyboard(view: View, insets: WindowInsets): WindowInsets {
        val keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom
        val bars = insets.getInsets(BARS)
        val top = if (keepClear[0]) bars.top else 0
        val right = if (keepClear[1]) bars.right else 0
        // Below the keyboard there is no navigation bar left to keep clear of.
        val bottom = if (keyboard > 0) keyboard else if (keepClear[2]) bars.bottom else 0
        val left = if (keepClear[3]) bars.left else 0
        view.setPadding(left, top, right, bottom)
        if (left + top + right + bottom == 0) return insets

        // What we kept clear ourselves is no longer the page's concern.
        fun rest(of: Insets) = Insets.of(
            if (left > 0) 0 else of.left,
            if (top > 0) 0 else of.top,
            if (right > 0) 0 else of.right,
            if (bottom > 0) 0 else of.bottom,
        )
        return WindowInsets.Builder(insets)
            .setInsets(WindowInsets.Type.ime(), Insets.NONE)
            .setInsets(WindowInsets.Type.systemBars(), rest(insets.getInsets(WindowInsets.Type.systemBars())))
            .setInsets(WindowInsets.Type.displayCutout(), rest(insets.getInsets(WindowInsets.Type.displayCutout())))
            .build()
    }

    /**
     * The page's answer to "how much room do the bars take?" (CSS pixels;
     * top, right, bottom, left). Where Android says there is a bar and the
     * page says there is none, this WebView is too old to pass it on, and
     * that side is kept clear from here on.
     */
    fun pageSafeAreas(page: List<Float>) {
        val insets = root.rootWindowInsets ?: return
        // While the keyboard is up the bottom bar is hidden behind it; no telling then.
        val keyboardUp = insets.getInsets(WindowInsets.Type.ime()).bottom > 0
        val bars = insets.getInsets(BARS)
        val real = intArrayOf(bars.top, bars.right, bars.bottom, bars.left)
        val density = resources.displayMetrics.density
        var changed = false
        for (side in 0..3) {
            if (keepClear[side] || real[side] == 0 || (side == 2 && keyboardUp)) continue
            if (page[side] * density < real[side] - 2 * density) {
                keepClear[side] = true
                changed = true
            }
        }
        if (changed) root.requestApplyInsets()
    }

    /** The first-run screen: one button per thing Android needs a yes for. Built in code; there is no layout file. */
    private fun permissionList(missing: List<Need>): View {
        val dp = resources.displayMetrics.density
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding((24 * dp).toInt(), (48 * dp).toInt(), (24 * dp).toInt(), (48 * dp).toInt())
        }
        column.addView(TextView(this).apply {
            text = getString(R.string.app_name)
            val size = (52 * dp).toInt()
            val mark = getDrawable(R.mipmap.ic_launcher)?.apply { setBounds(0, 0, size, size) }
            setCompoundDrawablesRelative(mark, null, null, null)
            compoundDrawablePadding = (8 * dp).toInt()
            gravity = Gravity.CENTER_VERTICAL
            textSize = 30f
            setTextColor(0xFFF4EAD5.toInt())
            typeface = android.graphics.Typeface.SERIF
        })
        column.addView(TextView(this).apply {
            text = "Android asks for these once. Then this screen goes away."
            textSize = 16f
            setTextColor(0xFFE1B969.toInt())
            setPadding(0, (8 * dp).toInt(), 0, (24 * dp).toInt())
        })
        for (need in missing) {
            column.addView(
                Button(this).apply {
                    text = need.button
                    isAllCaps = false
                    textSize = 16f
                    setOnClickListener { Permissions.ask(this@MainActivity, need) }
                },
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT),
            )
            column.addView(TextView(this).apply {
                text = need.why
                textSize = 13f
                setTextColor(0xFFB5C5BC.toInt())
                setPadding((4 * dp).toInt(), (2 * dp).toInt(), (4 * dp).toInt(), (18 * dp).toInt())
            })
        }
        return ScrollView(this).apply {
            setBackgroundColor(getColor(R.color.night))
            // Keeps the list clear of the status and navigation bars.
            fitsSystemWindows = true
            isFillViewport = true
            addView(column, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
    }

    companion object {
        const val PICK_FILES = 41
        const val RECORD_VOICE = 42
        const val SAVE_MEDIA = 43
        private val BARS = WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
        private const val STATE_URL = "url"
    }
}
