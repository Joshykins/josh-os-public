package os.josh.phone

import android.app.Activity
import android.app.AlertDialog
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.SystemClock
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection

/** No WebView bridge, arbitrary URLs or remote install commands. Only this package can replace itself. */
class PhoneUpdates(private val parts: Parts) {
    private val app = parts.app
    private val prefs = app.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private val worker = Executors.newSingleThreadExecutor()
    private val pm = app.packageManager
    private val flags = PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong())
    private val installed by lazy {
        UpdateBuild(BuildConfig.VERSION_CODE.toLong(), BuildConfig.VERSION_NAME, UpdateBuild.digest(File(app.applicationInfo.sourceDir)))
    }
    @Volatile var foreground = false
    private var next = 0L
    @Volatile private var retryDownloadAt = 0L
    private var busy = false
    @Volatile private var awaitingBackground = false

    fun backgrounded() {
        foreground = false
        if (awaitingBackground) checkSoon(force = true)
    }

    private fun automatic() = prefs.getBoolean("optedIn", false) && pm.canRequestPackageInstalls()

    fun offerSetup(activity: Activity, explicit: Boolean) {
        if (!explicit && prefs.getBoolean("asked", false)) return
        prefs.edit().putBoolean("asked", true).apply()
        val enabled = automatic()
        AlertDialog.Builder(activity)
            .setTitle("Josh OS updates · ${BuildConfig.VERSION_NAME}")
            .setMessage(if (enabled) "Automatic updates are on. Josh OS checks for newer signed versions over Wi-Fi or mobile data when connected. Android may ask you to confirm."
                else "Automatically update Josh OS over Wi-Fi or mobile data? Only newer versions signed with this app’s key are accepted. Choose Allow from this source for Josh OS in Android settings. Long-press the app icon → App updates to change this later.")
            .setPositiveButton(if (enabled) "Check again" else "Enable updates") { _, _ ->
                retryDownloadAt = 0L
                prefs.edit().putBoolean("optedIn", true).remove("attempted").apply()
                if (!pm.canRequestPackageInstalls()) {
                    activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${app.packageName}")))
                } else checkSoon(force = true)
            }
            .setNegativeButton(if (enabled) "Turn off" else "Later") { _, _ ->
                prefs.edit().putBoolean("optedIn", false).apply()
                if (enabled) activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${app.packageName}")))
            }
            .setNeutralButton(if (enabled) "Close" else null, null)
            .show()
    }

    // Piggyback on the existing connection, never block messaging or wake a sleeping device.
    @Synchronized fun checkSoon(force: Boolean = false) {
        if (BuildConfig.DEBUG || busy || (!force && SystemClock.elapsedRealtime() < next)) return
        val token = parts.pairing.token() ?: return
        busy = true
        worker.execute {
            try {
                val current = installed
                val reply = request(token, "", current.report(automatic())) { connection ->
                    JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
                }
                val update = reply.optJSONObject("latest")?.let { UpdateBuild.newer(it, current.code) } ?: return@execute
                if (!automatic() || prefs.getLong("attempted", 0) >= update.code) return@execute
                awaitingBackground = foreground
                if (awaitingBackground) return@execute
                if (SystemClock.elapsedRealtime() < retryDownloadAt) return@execute
                // Bound mobile data usage if an interrupted or invalid APK keeps being offered.
                retryDownloadAt = SystemClock.elapsedRealtime() + 30 * 60_000L
                val apk = File(app.cacheDir, "self-update.apk")
                try {
                    download(token, update, apk)
                    retryDownloadAt = 0L
                    if (automatic() && !foreground && token == parts.pairing.token()) install(update, apk)
                } finally {
                    apk.delete()
                }
            } catch (e: Exception) {
                Log.w(TAG, "Update check unavailable: ${e.javaClass.simpleName}")
            } finally {
                synchronized(this) { busy = false; next = SystemClock.elapsedRealtime() + 60_000 }
            }
        }
    }

    private fun <T> request(token: String, path: String, report: JSONObject?, read: (HttpsURLConnection) -> T): T {
        val connection = URL(Server.URL + "/api/phone/update" + path).openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 30_000
            connection.setRequestProperty("Authorization", "Bearer $token")
            if (report != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(report.toString().toByteArray()) }
            }
            check(connection.responseCode == 200)
            return read(connection)
        } finally {
            connection.disconnect()
        }
    }

    private fun PackageInfo.signer() = signingInfo?.apkContentsSigners?.singleOrNull()?.toByteArray()

    private fun download(token: String, build: UpdateBuild, apk: File) {
        request(token, "/${build.sha256}.apk", null) { connection ->
            val size = connection.contentLength
            check(size in 1..16 * 1024 * 1024 && connection.contentType == "application/vnd.android.package-archive")
            connection.inputStream.use { input ->
                apk.outputStream().use { output ->
                    val buffer = ByteArray(65536)
                    var remaining = size
                    while (remaining > 0) {
                        val count = input.read(buffer, 0, minOf(buffer.size, remaining))
                        check(count > 0)
                        output.write(buffer, 0, count)
                        remaining -= count
                    }
                    check(input.read() == -1)
                }
            }
        }
        val hash = UpdateBuild.digest(apk)
        check(hash == build.sha256)
        val archive = checkNotNull(pm.getPackageArchiveInfo(apk.path, flags))
        val own = pm.getPackageInfo(app.packageName, flags)
        check(build.matches(archive.packageName, own.packageName, own.longVersionCode, archive.longVersionCode,
            archive.versionName, archive.signer(), own.signer(), hash))
    }

    private fun install(build: UpdateBuild, apk: File) {
        val installer = pm.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(app.packageName)
            setSize(apk.length())
            setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, apk.length()).use { output ->
                    apk.inputStream().use { it.copyTo(output) }
                    session.fsync(output)
                }
                // Android fills in the status. Keep the callback explicit and private.
                val result = PendingIntent.getBroadcast(app, id, Intent(app, InstallResult::class.java),
                    PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                check(automatic() && !foreground)
                check(prefs.edit().putLong("attempted", build.code).commit())
                session.commit(result.intentSender)
            }
        } catch (e: Exception) {
            installer.abandonSession(id)
            throw e
        }
    }

    companion object { const val SETTINGS = "os.josh.phone.UPDATES" }
}

/** A self-update kills the old process before its completion callback can be delivered. */
class Updated : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.cancel(42)
        val listener = Watcher.component(context)
        if (manager.isNotificationListenerAccessGranted(listener)) NotificationListenerService.requestRebind(listener)
        Parts.of(context).updates.checkSoon(force = true)
    }
}

class InstallResult : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val manager = context.getSystemService(NotificationManager::class.java)
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_SUCCESS) {
            manager.cancel(42)
            return
        }
        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) return
        val confirm = if (status == PackageInstaller.STATUS_PENDING_USER_ACTION)
            intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java) else null
        val open = confirm ?: Intent(context, MainActivity::class.java).setAction(PhoneUpdates.SETTINGS)
        val tap = PendingIntent.getActivity(context, intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, 0),
            open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        manager.createNotificationChannel(NotificationChannel("updates", "App updates", NotificationManager.IMPORTANCE_LOW))
        manager.notify(42, Notification.Builder(context, "updates")
            .setSmallIcon(R.drawable.ic_alert)
            .setContentTitle(if (confirm != null) "Confirm Josh OS update" else "Josh OS couldn’t update")
            .setContentText(if (confirm != null) "Tap to review in Android." else "Tap to review update settings.")
            .setContentIntent(tap).setAutoCancel(true).build())
    }
}
