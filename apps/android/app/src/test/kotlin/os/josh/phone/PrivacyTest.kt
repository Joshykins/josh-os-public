package os.josh.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import os.josh.phone.Privacy.Candidate
import os.josh.phone.Privacy.Drop

/**
 * The privacy filter against things a real phone shows. Each list is
 * meant to be added to: when something slips through or is wrongly
 * dropped, put the sample here first.
 */
class PrivacyTest {
    private val own = "os.josh.phone"

    private fun verdict(n: Candidate) = Privacy.verdict(n, own)

    // --- apps -------------------------------------------------------------------

    @Test
    fun `banks, wallets, password managers and authenticators are private`() {
        val private = listOf(
            // Banks and brokers
            "com.chase.sig.android", "com.infonow.bofa", "com.wf.wellsfargomobile", "com.citi.citimobile",
            "com.konylabs.capitalone", "com.usaa.mobile.android.usaa", "com.usbank.mobilebanking",
            "com.tdbank", "com.ally.MobileBanking", "com.schwab.mobile", "com.fidelity.android",
            "com.americanexpress.android.acctsvcs.us", "com.discoverfinancial.mobile", "com.navyfederal.android",
            "com.revolut.revolut", "com.monzo.android", "com.starlingbank.android", "de.number26.android",
            "uk.co.hsbc.hsbcukmobilebanking", "com.rbc.mobile.android", "com.robinhood.android",
            "com.clairmail.fth", "com.key.android", "com.truist.mobile", "com.bankofthewest.mobile",
            "org.examplecreditunion.app", "com.mybanque.particuliers",
            // Wallets and paying people
            "com.paypal.android.p2pmobile", "com.venmo", "com.squareup.cash", "com.zellepay.zelle",
            "com.google.android.apps.walletnfcrel", "com.google.android.apps.nbu.paisa.user",
            "com.samsung.android.spay", "com.klarna.android", "com.coinbase.android", "io.metamask",
            "com.wallet.crypto.trustapp", "net.one97.paytm", "com.phonepe.app.pay",
            // Password managers
            "com.agilebits.onepassword", "com.onepassword.android", "com.x8bit.bitwarden",
            "com.lastpass.lpandroid", "com.dashlane", "keepass2android.keepass2android",
            "com.kunzisoft.keepass.libre", "com.keepersecurity.passwordmanager", "proton.android.pass",
            // Authenticators
            "com.google.android.apps.authenticator2", "com.azure.authenticator", "com.authy.authy",
            "com.duosecurity.duomobile", "com.okta.android.auth", "com.beemdevelopment.aegis",
            "org.fedorahosted.freeotp", "com.twofasapp", "com.example.my2fa", "com.yubico.yubioath",
        )
        for (pkg in private) {
            assertTrue("$pkg should be private", Privacy.isPrivateApp(pkg))
            assertEquals(pkg, Drop.PRIVATE_APP, verdict(Candidate(pkg = pkg, title = "Payment received", text = "You got $20")))
        }
    }

    @Test
    fun `an app is private when only its name on screen gives it away`() {
        assertTrue(Privacy.isPrivateApp("com.acme.mobile", "First Community Bank"))
        assertTrue(Privacy.isPrivateApp("org.sdccu.app", "San Diego County Credit Union"))
        assertTrue(Privacy.isPrivateApp("com.acme.app", "Google Pay"))
        assertTrue(Privacy.isPrivateApp("com.acme.app", "Okta Verify"))
        assertTrue(Privacy.isPrivateApp("com.acme.app", "Passwords"))
        assertTrue(Privacy.isPrivateApp("com.acme.app", "Acme Authenticator"))
    }

    @Test
    fun `everyday apps are not private`() {
        val everyday = mapOf(
            "com.whatsapp" to "WhatsApp",
            "org.telegram.messenger" to "Telegram",
            "org.thoughtcrime.securesms" to "Signal",
            "com.google.android.apps.messaging" to "Messages",
            "com.google.android.gm" to "Gmail",
            "com.google.android.calendar" to "Calendar",
            "com.google.android.dialer" to "Phone",
            "com.google.android.apps.photos" to "Photos",
            "com.android.vending" to "Google Play Store",
            "com.Slack" to "Slack",
            "com.discord" to "Discord",
            "com.microsoft.teams" to "Teams",
            "com.microsoft.office.outlook" to "Outlook",
            "com.instagram.android" to "Instagram",
            "com.linkedin.android" to "LinkedIn",
            "com.spotify.music" to "Spotify",
            "com.ubercab" to "Uber",
            "com.dd.doordash" to "DoorDash",
            "com.amazon.mShop.android.shopping" to "Amazon Shopping",
            "com.papaya.app" to "Papaya",
            "com.todoist" to "Todoist",
            "com.github.android" to "GitHub",
            "com.android.shell" to "Shell",
        )
        for ((pkg, label) in everyday) assertFalse("$pkg should not be private", Privacy.isPrivateApp(pkg, label))
    }

    // --- login codes --------------------------------------------------------------

    @Test
    fun `login and verification codes are dropped`() {
        val codes = listOf(
            "Your code is 493021",
            "493021 is your verification code",
            "G-493021 is your Google verification code.",
            "Your Uber code is 4821. Never share this code.",
            "Use 482 913 to verify your Instagram account.",
            "Your WhatsApp code: 482-913\nDon't share this code with others",
            "Microsoft account security code: 4829137",
            "Your one-time passcode is 48291375. It expires in 10 minutes.",
            "Enter OTP 482913 to complete the transaction. Do not share it with anyone.",
            "Your PIN is 4829",
            "Amazon: Sign in attempt. Use 482913 to approve.",
            "2FA: 482913",
            "Log in to Slack with 482-913",
            "Tu código de verificación es 482913",
            "<#> Your ExampleApp code is: 123ABC78 FA+9qCX9VSu",
            "Your login is waiting.\n\n@example.com #482913",
            "Your verification code is X7K-9QP",
            "Password reset code: 482913. If you didn't ask for this, ignore it.",
            "Use this to authenticate: 482913",
        )
        for (text in codes) {
            assertTrue("text should be private: $text", Privacy.textIsPrivate(text))
            assertEquals(text, Drop.LOGIN_CODE, verdict(Candidate(pkg = "com.google.android.apps.messaging", title = "24273", text = text)))
        }
    }

    @Test
    fun `a title that names a code covers the whole message`() {
        val long = "Hello Josh, thanks for being with us. " + "We appreciate your business very much. ".repeat(4) + "493021"
        assertEquals(Drop.LOGIN_CODE, verdict(Candidate(pkg = "com.example.shop", title = "Your verification code", text = long)))
        assertEquals(Drop.LOGIN_CODE, verdict(Candidate(pkg = "com.example.shop", title = "493021", text = "is your sign-in code")))
    }

    @Test
    fun `ordinary messages with numbers get through`() {
        val ordinary = listOf(
            "Are we still on for lunch?",
            "Dinner on Friday at 1930?",
            "Call me back on 555-0142 when you can",
            "Your order #48291375 has shipped and arrives Tuesday",
            "Flight UA 1482 is delayed by 40 minutes",
            "It was back in 2019 I think, maybe 2020",
            "Happy birthday!! 🎉",
            "Meet at 221B Baker Street",
            "The total came to $1,482.50, I'll send you half",
            "pinning this for later",
            "I signed the lease, moving in on the 12th",
        )
        for (text in ordinary) {
            assertFalse("should get through: $text", Privacy.textIsPrivate(text))
            assertNull(text, verdict(Candidate(pkg = "com.whatsapp", title = "Sam", text = text)))
        }
    }

    @Test
    fun `nothing in a message is no code`() {
        assertFalse(Privacy.textIsPrivate(null))
        assertFalse(Privacy.textIsPrivate(""))
        assertFalse(Privacy.looksLikeLoginCode(null, null))
    }

    // --- what Android marks, and noise ------------------------------------------------

    private val chat = Candidate(pkg = "com.whatsapp", appLabel = "WhatsApp", title = "Sam", text = "Are we still on for lunch?", category = "msg")

    @Test
    fun `an ordinary chat message is reported`() {
        assertNull(verdict(chat))
        assertNull(verdict(Candidate(pkg = "com.google.android.gm", title = "Ana Pérez", text = "Minutes from Tuesday", category = "email")))
        assertNull(verdict(Candidate(pkg = "com.android.shell", title = "Test", text = "Hello from adb")))
        assertNull(verdict(Candidate(pkg = "com.google.android.dialer", title = "Missed call", text = "Mum", category = "missed_call")))
    }

    @Test
    fun `secret and redacted notifications are dropped`() {
        assertEquals(Drop.SECRET, verdict(chat.copy(secret = true)))
        assertEquals(Drop.REDACTED, verdict(chat.copy(redacted = true)))
    }

    @Test
    fun `our own notifications are dropped, test build included`() {
        assertEquals(Drop.OWN, verdict(Candidate(pkg = own, title = "WhatsApp · Sam", text = "Your car is being towed")))
        assertEquals(Drop.OWN, verdict(Candidate(pkg = "$own.debug", title = "WhatsApp · Sam", text = "Your car is being towed")))
        assertEquals(Drop.OWN, Privacy.verdict(Candidate(pkg = own, title = "a", text = "b"), "$own.debug"))
    }

    @Test
    fun `noise is dropped`() {
        assertEquals(Drop.SUMMARY, verdict(chat.copy(groupSummary = true)))
        assertEquals(Drop.ONGOING, verdict(chat.copy(ongoing = true)))
        assertEquals(Drop.ONGOING, verdict(chat.copy(foregroundService = true)))
        assertEquals(Drop.MEDIA, verdict(Candidate(pkg = "com.spotify.music", title = "Song", text = "Artist", category = "transport")))
        assertEquals(Drop.MEDIA, verdict(Candidate(pkg = "com.android.chrome", title = "file.zip", text = "Downloading", mediaOrProgress = true)))
        assertEquals(Drop.MEDIA, verdict(Candidate(pkg = "com.google.android.apps.maps", title = "Turn left", text = "200 m", category = "navigation")))
        assertEquals(Drop.MEDIA, verdict(Candidate(pkg = "com.google.android.dialer", title = "Mum", text = "Incoming call", category = "call")))
        assertEquals(Drop.SYSTEM, verdict(Candidate(pkg = "android", title = "USB debugging connected", text = "Tap to turn off")))
        assertEquals(Drop.SYSTEM, verdict(Candidate(pkg = "com.android.systemui", title = "Screenshot saved", text = "Tap to view")))
        assertEquals(Drop.EMPTY, verdict(Candidate(pkg = "com.whatsapp", title = " ", text = null)))
    }

    @Test
    fun `privacy wins over noise, so nothing private is ever only "noise"`() {
        val bankSummary = Candidate(pkg = "com.chase.sig.android", title = "Chase", text = "2 new alerts", groupSummary = true)
        assertEquals(Drop.PRIVATE_APP, verdict(bankSummary))
        val codeOngoing = chat.copy(text = "Your code is 493021", ongoing = true)
        assertEquals(Drop.LOGIN_CODE, verdict(codeOngoing))
    }
}
