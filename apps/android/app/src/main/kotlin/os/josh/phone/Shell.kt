package os.josh.phone

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.provider.MediaStore
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * The WebView that shows josh-os, set up to behave like a browser tab
 * that belongs to the app: it stays signed in, opens other sites in the
 * real browser, and can pick files and take photos for uploads.
 *
 * Everything the user sees in it comes from the server, so the look and
 * the screens change without a new version of this app.
 */
@SuppressLint("SetJavaScriptEnabled")
class Shell(private val activity: MainActivity) {
    val view = WebView(activity)

    private val main = Handler(Looper.getMainLooper())
    private val nudgeBridge = Runnable { Parts.of(activity).bridge.nudge() }
    private val media = WebMedia(Server.URL, BuildConfig.DEBUG)
    private val downloads = MediaDownloads(activity)
    private var microphone: PermissionRequest? = null

    /** The page waiting for files, while the picker is open. */
    private var filesWanted: ValueCallback<Array<Uri>>? = null

    /** Where the camera was told to put a photo, if it was offered. */
    private var photo: Uri? = null

    init {
        view.setBackgroundColor(activity.getColor(R.color.night))
        view.settings.apply {
            javaScriptEnabled = true
            // The web app keeps its copy of the notes and tasks in the page's own storage.
            domStorageEnabled = true
            setSupportMultipleWindows(false)
            allowFileAccess = false
            // The page has its own dark look; Android must not recolour it.
            isAlgorithmicDarkeningAllowed = false
        }
        // The sign-in cookie must survive the app being closed.
        CookieManager.getInstance().setAcceptCookie(true)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        view.webViewClient = Pages()
        view.webChromeClient = Chrome()
        view.setDownloadListener { address, _, disposition, mime, _ ->
            media.download(view.url, address)?.let {
                downloads.chooseDestination(it, disposition, mime)
                return@setDownloadListener
            }
            if (url == null) return@setDownloadListener
            val root = "${Server.URL}/api/studio/"
            val name = address.substringAfterLast('/')
            if (address == root + POSTER || address == root + "studio-brand.zip" ||
                (address == root + "brand/" + name && BRAND_FILE.matches(name))
            ) {
                val type = DOWNLOAD_TYPES[name.substringAfterLast('.')] ?: return@setDownloadListener
                saveArtwork(address, name, type)
            }
        }
    }

    // Only the explicit download link calls this. Keep cookies in the app and
    // never forward them to another location, even if the server redirects.
    private fun saveArtwork(address: String, name: String, type: String) {
        val context = activity.applicationContext
        val cookie = CookieManager.getInstance().getCookie(address)
        val resolver = context.contentResolver
        Toast.makeText(context, "Downloading $name…", Toast.LENGTH_SHORT).show()
        thread(name = "artwork-download") {
            val saved = runCatching {
                val connection = URL(address).openConnection() as HttpURLConnection
                try {
                    connection.instanceFollowRedirects = false
                    connection.connectTimeout = 15_000
                    connection.readTimeout = 30_000
                    if (cookie != null) connection.setRequestProperty("Cookie", cookie)
                    check(connection.responseCode == 200 && connection.contentType?.substringBefore(';') == type)
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, name)
                        put(MediaStore.Downloads.MIME_TYPE, type)
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val file = checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
                    try {
                        val bytes = connection.inputStream.use { input ->
                            checkNotNull(resolver.openOutputStream(file)).use { input.copyTo(it) }
                        }
                        check(bytes > 0 && (connection.contentLengthLong < 0 || bytes == connection.contentLengthLong))
                        values.clear()
                        values.put(MediaStore.Downloads.IS_PENDING, 0)
                        check(resolver.update(file, values, null, null) == 1)
                    } catch (error: Exception) {
                        resolver.delete(file, null, null)
                        throw error
                    }
                } finally {
                    connection.disconnect()
                }
            }.isSuccess
            main.post {
                val message = if (saved) "$name saved to Downloads" else "Couldn’t save $name. Check your sign-in and connection."
                Toast.makeText(context, message, Toast.LENGTH_LONG).show()
            }
        }
    }

    val url: String? get() = view.url?.takeIf { Server.owns(Uri.parse(it)) }

    fun load(address: String? = null) = view.loadUrl(address ?: Server.URL)

    /** Shows one inbox item, the way the web app's own links do. */
    fun openItem(id: String) {
        val path = "#/inbox/${Uri.encode(id)}"
        if (url == null) load("${Server.URL}/$path") else view.evaluateJavascript("location.hash = ${quoted(path)}", null)
    }

    /**
     * Asks the page how much room it thinks the status and navigation
     * bars take (its CSS `env(safe-area-inset-*)`), in CSS pixels as
     * top, right, bottom, left. Older WebViews answer 0 for the bars, and
     * the page would then draw its buttons underneath them; MainActivity
     * uses the answer to decide whether it has to keep the page clear itself.
     */
    fun checkSafeAreas() {
        if (url == null) return
        main.postDelayed({
            if (url != null) {
                view.evaluateJavascript(SAFE_AREA_PROBE) { answer ->
                    val sides = answer?.trim('"')?.split(',')?.mapNotNull { it.toFloatOrNull() }
                    if (sides?.size == 4) activity.pageSafeAreas(sides)
                }
            }
        }, 400)
    }

    fun destroy() {
        main.removeCallbacksAndMessages(null)
        cancelRequests()
        (view.parent as? android.view.ViewGroup)?.removeView(view)
        view.destroy()
    }

    // --- pages ------------------------------------------------------------------------

    private inner class Pages : WebViewClient() {
        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) = cancelRequests()

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (Server.owns(request.url)) return false
            // Another site, a phone number, an email address: not ours to show.
            try {
                activity.startActivity(Intent(Intent.ACTION_VIEW, request.url).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (e: Exception) {
                // Nothing on the phone opens that kind of link.
            }
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            // Traffic to josh-os while unpaired may be the user signing in. The cookie only
            // arrives with the answer, so the bridge is told now and again a little later.
            if (Parts.of(activity).pairing.token() == null && Server.owns(request.url)) {
                main.removeCallbacks(nudgeBridge)
                main.postDelayed(nudgeBridge, 1_500)
            }
            return null
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) = activity.backChanged()

        override fun onPageFinished(view: WebView, url: String?) {
            activity.backChanged()
            checkSafeAreas()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            // Only when the page itself would not load; a missing image is the page's business.
            if (request.isForMainFrame && Server.owns(request.url)) view.loadDataWithBaseURL(null, OFFLINE_PAGE, "text/html", "utf-8", null)
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // Android killed the page's process (low memory) or it crashed. Returning true
            // keeps the app alive; a WebView in this state cannot be used again, so start over.
            activity.rebuildShell()
            return true
        }
    }

    // --- voice messages, files and photos ----------------------------------------------

    private fun cancelRequests() {
        microphone?.deny()
        microphone = null
        filesChosen(Activity.RESULT_CANCELED, null)
        downloads.cancel()
    }

    // A third-party picker must not be able to use our own SMS or contacts permissions.
    private fun granted(uri: Uri, mode: Int) = uri.scheme == "content" &&
        activity.checkUriPermission(uri, Process.myPid(), Process.myUid(), mode) == PERMISSION_GRANTED

    fun saveMedia(destination: Uri?) = downloads.save(destination?.takeIf {
        media.trusts(view.url) && granted(it, Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
    })

    private fun mayRecord(request: PermissionRequest) =
        view.isShown && media.mayRecord(view.url, request.origin.toString(), request.resources)

    private fun hasMicrophonePermission() = activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PERMISSION_GRANTED

    fun microphoneAnswered(results: IntArray) {
        val request = microphone ?: return
        microphone = null
        // The page or its frame may have gone away while Android was asking.
        if (results.singleOrNull() == PERMISSION_GRANTED && hasMicrophonePermission() && mayRecord(request)) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else request.deny()
    }

    private inner class Chrome : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) {
            when {
                microphone != null || !mayRecord(request) -> request.deny()
                hasMicrophonePermission() -> request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                else -> {
                    microphone = request
                    activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MainActivity.RECORD_VOICE)
                }
            }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (microphone === request) microphone = null
        }

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            if (!media.trusts(view.url) || filesWanted != null) return false
            filesWanted = callback

            val pick = params.createIntent()
            val upload = UploadTypes(params.acceptTypes, MimeTypeMap.getSingleton()::getMimeTypeFromExtension)
            val types = upload.types
            pick.type = types.singleOrNull() ?: "*/*"
            if (types.size > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            val chooser = Intent.createChooser(pick, null)

            // When pictures are welcome, offer the camera beside the picker.
            photo = if (upload.acceptsPhoto) newPhoto() else null
            val camera = photo?.let {
                Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                    .putExtra(MediaStore.EXTRA_OUTPUT, it)
                    .apply { clipData = ClipData.newRawUri(null, it) }
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            if (camera != null) {
                if (params.isCaptureEnabled && upload.imagesOnly && openPicker(camera)) return true
                chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camera))
            }
            if (!openPicker(chooser)) filesChosen(Activity.RESULT_CANCELED, null)
            return true
        }

        private fun openPicker(intent: Intent): Boolean = try {
            @Suppress("DEPRECATION") // The replacement needs a library; this app has none.
            activity.startActivityForResult(intent, MainActivity.PICK_FILES)
            true
        } catch (e: Exception) {
            false
        }
    }

    /** The picker (or camera) came back. Always answers the page, or it would never open a picker again. */
    fun filesChosen(resultCode: Int, data: Intent?) {
        val taken = photo
        photo = null
        val picked = ArrayList<Uri>()
        if (resultCode == Activity.RESULT_OK && media.trusts(view.url)) {
            data?.clipData?.let { clip -> for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(picked::add) }
            if (picked.isEmpty()) data?.data?.let(picked::add)
            picked.removeAll { it != taken && !granted(it, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
            // The camera answers with no address of its own: the photo is where we told it to put it.
            if (picked.isEmpty() && taken != null && hasBytes(taken)) picked += taken
        }
        // A photo slot that was not used would otherwise sit in the gallery as an empty picture.
        if (taken != null && taken !in picked) runCatching { activity.contentResolver.delete(taken, null, null) }
        filesWanted?.onReceiveValue(if (picked.isEmpty()) null else picked.toTypedArray())
        filesWanted = null
    }

    /** A place in the phone's gallery for the camera to write to. Needs no permission. */
    private fun newPhoto(): Uri? = try {
        activity.contentResolver.insert(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, "josh-os-${System.currentTimeMillis()}.jpg")
                put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            },
        )
    } catch (e: Exception) {
        null
    }

    private fun hasBytes(uri: Uri): Boolean = try {
        activity.contentResolver.openInputStream(uri)?.use { it.read() != -1 } ?: false
    } catch (e: Exception) {
        false
    }

    private fun quoted(text: String) = "'" + text.replace("\\", "\\\\").replace("'", "\\'") + "'"

    private companion object {
        const val POSTER = "studio-poster.png"
        val BRAND_FILE = Regex("""[A-Za-z0-9-]+[.](png|svg|ttf|txt|css)""")
        val DOWNLOAD_TYPES = mapOf(
            "png" to "image/png", "svg" to "image/svg+xml", "zip" to "application/zip",
            "ttf" to "font/ttf", "txt" to "text/plain", "css" to "text/css",
        )
        const val SAFE_AREA_PROBE =
            "(()=>{const d=document.createElement('div');" +
                "d.style.cssText='position:fixed;visibility:hidden;top:env(safe-area-inset-top,0px);right:env(safe-area-inset-right,0px);" +
                "bottom:env(safe-area-inset-bottom,0px);left:env(safe-area-inset-left,0px)';" +
                "document.documentElement.appendChild(d);const c=getComputedStyle(d);" +
                "const r=[c.top,c.right,c.bottom,c.left].map(parseFloat).join(',');d.remove();return r})()"

        /**
         * Shown when josh-os cannot be reached and the page has no saved
         * copy of itself yet. It is a page, not a native screen, and it
         * retries by itself the moment the phone is back online.
         */
        val OFFLINE_PAGE = """
            <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
            <body style="margin:0;height:100vh;display:grid;place-items:center;background:#08090a;color:#f7f7f5;font:16px system-ui">
            <div style="text-align:center;padding:24px">
            <p>Can't reach Josh OS.</p>
            <a href="${Server.URL}" style="color:#39cef2">Try again</a>
            </div>
            <script>addEventListener("online", () => location.replace("${Server.URL}"))</script>
        """.trimIndent()
    }
}
