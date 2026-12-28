import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

// Release signing (§10.2) comes from keystore.properties next to this project, which git
// ignores: storeFile, storePassword, keyAlias, keyPassword. CI sets AZU_KEYSTORE_FILE,
// AZU_KEYSTORE_PASSWORD, AZU_KEY_ALIAS and AZU_KEY_PASSWORD instead; env wins. Without
// either a release build is unsigned. See docs/BETA.md. scripts/android-placeholder-key.sh makes a throwaway key for local test builds;
// the real upload key replaces it before the first Play upload and must never change after.
val keystoreProperties = Properties().apply {
    val propFile = rootProject.file("keystore.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 36
    // The one CI and the README install. Gradle strips the libraries with it; without a match it
    // would package them with their symbols.
    ndkVersion = "29.0.14206865"
    namespace = "com.azulul.azu"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        // The Google Play build has its own name. The GitHub betas keep the first one, or they
        // could not update. Neither can ever change. See docs/GOOGLE_PLAY.md.
        val forPlay = System.getenv("AZU_GOOGLE_PLAY") == "1"
        applicationId = if (forPlay) "com.azublaze.questline" else "com.azulul.azu"
        minSdk = 29
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    fun signing(env: String, prop: String): String? =
        System.getenv(env)?.takeIf { it.isNotBlank() } ?: keystoreProperties.getProperty(prop)
    signingConfigs {
        val store = signing("AZU_KEYSTORE_FILE", "storeFile")
        if (store != null) {
            create("release") {
                storeFile = file(store)
                storePassword = signing("AZU_KEYSTORE_PASSWORD", "storePassword")
                keyAlias = signing("AZU_KEY_ALIAS", "keyAlias")
                keyPassword = signing("AZU_KEY_PASSWORD", "keyPassword")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
        }
        getByName("release") {
            signingConfigs.findByName("release")?.let { signingConfig = it }
            optimization {
               enable = true
            }
            // Function names for the crash reports in Play Console (scripts/android-play.mjs).
            ndk {
                debugSymbolLevel = "SYMBOL_TABLE"
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

// Not in the debug block above: a build type has no `packaging` of its own, so it would set this for
// release builds too, and they would keep their symbols.
androidComponents {
    onVariants(selector().withBuildType("debug")) {
        it.packaging.jniLibs.keepDebugSymbols.add("**/*.so")
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
