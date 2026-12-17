package os.josh.phone

/**
 * What must never leave the phone, and what is only noise.
 *
 * Everything the app is about to queue passes through here first. The
 * server has no filter of its own, so a mistake in this file is a private
 * thing on someone else's disk. Hence the rule the whole file follows:
 * when unsure, drop — and say nothing about having dropped.
 *
 * Plain Kotlin on purpose (no Android classes), so it is tested on the
 * JVM with realistic samples: see PrivacyTest.
 */
object Privacy {

    /** Why a notification was dropped. Only ever logged by name, never sent. */
    enum class Drop { OWN, PRIVATE_APP, SECRET, REDACTED, LOGIN_CODE, SUMMARY, ONGOING, MEDIA, SYSTEM, EMPTY }

    /** The facts about one notification that the rules need, already read out of Android. */
    data class Candidate(
        val pkg: String,
        /** The app's name as the user sees it; some banks only give themselves away here. */
        val appLabel: String? = null,
        val title: String? = null,
        val text: String? = null,
        /** `Notification.category`, e.g. "transport" for a media player. */
        val category: String? = null,
        /** The app, or the user for this app's channel, asked to hide it on the lock screen. */
        val secret: Boolean = false,
        /** Android itself blanked the content before handing it to us (one-time codes, Android 15+). */
        val redacted: Boolean = false,
        val groupSummary: Boolean = false,
        val ongoing: Boolean = false,
        val foregroundService: Boolean = false,
        /** Carries a media session or a progress bar: a player, a download. */
        val mediaOrProgress: Boolean = false,
    )

    /** Null when the notification may be reported; otherwise the reason it may not. */
    fun verdict(n: Candidate, ownPackage: String): Drop? = when {
        // Our own alert is not news, and reporting it would loop.
        // (The test build has ".debug" on the end of its name; both count as us.)
        n.pkg.removeSuffix(".debug") == ownPackage.removeSuffix(".debug") -> Drop.OWN
        // The privacy rules come before the noise rules, so the logs name the real reason.
        isPrivateApp(n.pkg, n.appLabel) -> Drop.PRIVATE_APP
        n.secret -> Drop.SECRET
        n.redacted -> Drop.REDACTED
        looksLikeLoginCode(n.title, n.text) -> Drop.LOGIN_CODE
        n.groupSummary -> Drop.SUMMARY
        n.ongoing || n.foregroundService -> Drop.ONGOING
        n.mediaOrProgress || n.category in NOISY_CATEGORIES -> Drop.MEDIA
        n.pkg in SYSTEM_PACKAGES || SYSTEM_PREFIXES.any { n.pkg.startsWith(it) } -> Drop.SYSTEM
        n.title.isNullOrBlank() && n.text.isNullOrBlank() -> Drop.EMPTY
        else -> null
    }

    /** True when a text message (new or from history) must stay on the phone. */
    fun textIsPrivate(body: String?): Boolean = looksLikeLoginCode(null, body)

    // --- apps -----------------------------------------------------------------

    /** Banking, payment, password-manager and authenticator apps: by name, by family, by the look of the name. */
    fun isPrivateApp(pkg: String, label: String? = null): Boolean {
        val name = pkg.lowercase()
        if (name in PRIVATE_PACKAGES) return true
        if (PRIVATE_FAMILIES.any { name == it || name.startsWith("$it.") }) return true
        if (PRIVATE_WORDS.any { it in name }) return true
        // "pay" alone is too short to look for anywhere (it is inside "papaya"),
        // so it must start or end one part of the name: paypal, googlepay, pay.
        if (name.split('.', '_').any { it.startsWith("pay") || it.endsWith("pay") }) return true

        val shown = label?.lowercase() ?: return false
        if (PRIVATE_LABEL_PHRASES.any { it in shown }) return true
        return shown.split(Regex("[^a-z0-9]+")).any { it in PRIVATE_LABEL_WORDS }
    }

    /** The six words docs/phone.md names, then a few more of the same kind. */
    private val PRIVATE_WORDS = listOf(
        "bank", "authenticator", "otp", "2fa", "password", "wallet",
        "banc", "banq", "credit", "financ", "invest", "crypto", "money", "payment",
        "keepass", "passwd", "passkey", "securid", "vault",
    )

    private val PRIVATE_LABEL_PHRASES = listOf(
        "bank", "credit union", "authenticator", "password", "wallet", "2fa", "passkey", "banco", "banque",
    )
    private val PRIVATE_LABEL_WORDS = setOf("otp", "pay", "verify", "vault")

    /** Whole families: any package that is one of these or sits under it. */
    private val PRIVATE_FAMILIES = listOf(
        // Banks and brokers
        "com.chase", "com.wf", "com.wellsfargo", "com.citi", "com.capitalone", "com.konylabs.capitalone",
        "com.americanexpress", "com.usaa", "com.discoverfinancial", "com.schwab", "com.fidelity",
        "com.vanguard", "com.robinhood", "com.etrade", "com.tdameritrade", "com.revolut", "com.monzo",
        "com.sofi", "com.ally", "com.pnc", "com.navyfederal", "com.barclays", "com.hsbc", "com.htsu",
        "com.santander", "com.td", "com.rbc", "com.bmo", "com.cibc", "com.wealthfront", "com.betterment",
        "com.creditkarma", "com.experian", "com.intuit", "com.mint", "com.plaid", "com.chime", "com.onedebit",
        "com.varomoney", "com.current", "com.n26", "de.number26", "com.transferwise", "com.wise",
        "co.uk.getmondo", "uk.co.hsbc", "com.ing", "com.db", "com.commerzbank", "de.dkb", "com.bbva",
        // Wallets and paying people
        "com.paypal", "com.venmo", "com.squareup", "com.zellepay", "com.klarna", "com.affirm",
        "com.afterpaymobile", "com.stripe", "com.samsung.android.spay", "com.google.android.apps.walletnfcrel",
        "com.google.android.apps.nbu.paisa", "com.coinbase", "com.binance", "com.kraken", "io.metamask",
        "com.gemini", "piuk.blockchain", "com.ledger", "com.phantom", "exodusmovement.exodus",
        // Password managers
        "com.agilebits", "com.onepassword", "com.x8bit.bitwarden", "com.bitwarden", "com.lastpass",
        "com.dashlane", "keepass2android", "com.kunzisoft.keepass", "org.keepassdroid", "com.android.keepass",
        "com.keepersecurity", "com.callpod.android_apps.keeper", "com.nordpass", "proton.android.pass",
        "io.enpass", "com.siber.roboform", "com.samsung.android.samsungpass", "com.google.android.apps.passwords",
        // Authenticators
        "com.google.android.apps.authenticator2", "com.azure.authenticator", "com.authy", "com.duosecurity",
        "com.okta", "com.yubico", "org.fedorahosted.freeotp", "org.shadowice.flocke.andotp",
        "com.beemdevelopment.aegis", "com.twofasapp", "com.rsa", "com.salesforce.authenticator",
        "com.pingidentity", "com.entrust", "com.ibm.security.verifyapp", "com.blizzard.bma", "com.symantec.vip",
        "me.jmh.authenticatorpro", "com.onelogin",
    )

    /** Single packages that neither a family nor a word catches. */
    private val PRIVATE_PACKAGES = setOf(
        "com.infonow.bofa", "com.clairmail.fth", "com.key.android", "com.truist.mobile",
        "com.huntington.m", "com.mtb.mbanking.sc.retail.prod",
    )

    // --- login codes -----------------------------------------------------------

    /**
     * A 4–8 digit number (also "123 456" or "123-456") near a word like
     * "code" or "verify", or one of the machine formats apps use to hand
     * codes to each other. A year next to the word "security" is dropped
     * too; that is the price of "when unsure, drop".
     */
    fun looksLikeLoginCode(title: String?, text: String?): Boolean {
        val head = title.orEmpty()
        val body = text.orEmpty()
        if (head.isBlank() && body.isBlank()) return false

        // What Android's own code-reading APIs look for: "<#> Your code is…" and "@example.com #123456".
        if (body.trimStart().startsWith("<#>") || head.trimStart().startsWith("<#>")) return true
        if (WEB_OTP.containsMatchIn(body) || WEB_OTP.containsMatchIn(head)) return true

        val all = "$head\n$body"
        if (LETTER_CODE.containsMatchIn(all)) return true

        val words = WORDS.findAll(all).map { it.range }.toList()
        if (words.isEmpty()) return false
        val numbers = NUMBER.findAll(all).map { it.range }.toList()
        if (numbers.isEmpty()) return false

        // A title that says what it is ("Verification code") covers the whole message.
        if (WORDS.containsMatchIn(head)) return true
        return numbers.any { number -> words.any { word -> gap(number, word) <= NEAR } }
    }

    /** How many characters may sit between the number and the word for them to count as together. */
    private const val NEAR = 80

    private fun gap(a: IntRange, b: IntRange): Int = when {
        a.last < b.first -> b.first - a.last - 1
        b.last < a.first -> a.first - b.last - 1
        else -> 0
    }

    private val NUMBER = Regex("""(?<!\d)(?:\d{4,8}|\d{3}[ -]\d{3}|\d{4}[ -]\d{4})(?!\d)""")

    private val WORDS = Regex(
        """(?<![\p{L}\d])(?:codes?|otp|passcode|password|pin|verify|verif\p{L}*|one[- ]?time|2fa|""" +
            """login|log[- ]?in|sign[- ]?in|signin|security|authenticat\p{L}*|c[oó]digo|""" +
            """contrase[nñ]a|clave|mot de passe|kennwort|passwort)(?![\p{L}\d])""",
        RegexOption.IGNORE_CASE,
    )

    /** Codes with letters in them, right after the word: "code: X7K-9QP", "PIN is A1B2C3". */
    private val LETTER_CODE = Regex(
        """(?<![\p{L}\d])(?:code|passcode|otp|pin|password)(?![\p{L}\d])\W{0,3}(?:is|:|=)\W{0,3}(?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{3,11}(?![A-Za-z0-9])""",
        RegexOption.IGNORE_CASE,
    )

    private val WEB_OTP = Regex("""@[\w.-]+\s+#\w{4,}""")

    // --- noise -----------------------------------------------------------------

    /** Things that describe what the phone is doing right now, not something that happened. */
    private val NOISY_CATEGORIES = setOf(
        "transport", "service", "progress", "sys", "call", "navigation", "stopwatch", "workout",
        "location_sharing", "alarm", "status",
    )

    private val SYSTEM_PACKAGES = setOf("android", "com.android.systemui")
    private val SYSTEM_PREFIXES = listOf("com.android.providers.")
}
