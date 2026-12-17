package os.josh.phone

import android.app.Application

/**
 * Runs first whenever Android starts the app, whatever for: the screen,
 * the notification listener, or a text arriving.
 */
class App : Application() {
    override fun onCreate() {
        super.onCreate()
        // Watch the SMS store from the start (it does nothing until texts are allowed).
        Parts.of(this).texts.start()
    }
}
