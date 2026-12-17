import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Where the real josh-os lives. Only release builds need it:
//   ./gradlew assembleRelease -Pjoshos.url=https://…
val serverUrl: String? = providers.gradleProperty("joshos.url").orNull?.trim()?.trimEnd('/')

// A release keystore is optional (see the README). Without one the release
// build is signed with this machine's debug key, which is fine for one
// person installing over USB.
val keystorePath: String? = providers.gradleProperty("joshos.keystore").orNull

android {
    namespace = "os.josh.phone"
    compileSdk = 36

    defaultConfig {
        applicationId = "os.josh.phone"
        minSdk = 33
        targetSdk = 36
        versionCode = 14
        versionName = "0.2.11"
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = providers.gradleProperty("joshos.keystore.password").orNull
                keyAlias = providers.gradleProperty("joshos.key.alias").orNull
                keyPassword = providers.gradleProperty("joshos.key.password").orNull
            }
        }
    }

    buildTypes {
        debug {
            // Its own package name, so a test build never replaces the real app.
            applicationIdSuffix = ".debug"
            // The test server on this Mac, reached with `adb reverse tcp:4477 tcp:4477`.
            buildConfigField("String", "SERVER_URL", "\"http://localhost:4477\"")
            // Plain http is allowed here and nowhere else.
            manifestPlaceholders["cleartext"] = "true"
        }
        release {
            buildConfigField("String", "SERVER_URL", "\"${serverUrl.orEmpty()}\"")
            manifestPlaceholders["cleartext"] = "false"
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

// A release build without a server address would be an app that opens nothing.
gradle.taskGraph.whenReady {
    val buildsRelease = allTasks.any { it.project == project && it.name.contains("Release") }
    if (buildsRelease && serverUrl?.startsWith("https://") != true) {
        throw GradleException("A release build needs the server address: -Pjoshos.url=https://… (https only).")
    }
}

dependencies {
    // Nothing but Android itself at run time. These two are for the JVM tests.
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}

// Opt in so the original Android build still works without Go and the NDK.
val googleMessages = providers.gradleProperty("joshos.messages").orElse(providers.environmentVariable("JOSH_OS_MESSAGES")).orNull == "true"
android.defaultConfig.buildConfigField("boolean", "GOOGLE_MESSAGES", googleMessages.toString())
if (googleMessages) {
    val buildMessages by tasks.registering(Exec::class) {
        workingDir(rootProject.file("messages"))
        commandLine("sh", "build.sh")
        inputs.dir(rootProject.file("messages"))
        outputs.dir(layout.buildDirectory.dir("googleMessages"))
    }
    android.sourceSets["main"].jniLibs.srcDir(layout.buildDirectory.dir("googleMessages"))
    tasks.named("preBuild") { dependsOn(buildMessages) }
}
