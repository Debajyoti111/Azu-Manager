import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.azu.nativebridge"
    compileSdk = 36

    defaultConfig {
        minSdk = 29
        consumerProguardFiles("consumer-rules.pro")
        // The app's public licence key from Play Console. It checks purchases, and an app built
        // with it sells Questline Plus (docs/PLUS.md).
        val key = providers.environmentVariable("AZU_PLAY_LICENSE_KEY").getOrElse("")
        buildConfigField("String", "PLAY_LICENSE_KEY", "\"$key\"")
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.6.0")
    implementation("com.fasterxml.jackson.core:jackson-databind:2.15.3")
    // QR scan for Wi-Fi sync: CameraX preview + ML Kit's bundled (offline) barcode model.
    implementation("androidx.camera:camera-camera2:1.4.2")
    implementation("androidx.camera:camera-lifecycle:1.4.2")
    implementation("androidx.camera:camera-view:1.4.2")
    implementation("com.google.mlkit:barcode-scanning:17.3.0")
    // Handwriting to text, on the device. Its model (about 20 MB a language) is downloaded on first use.
    implementation("com.google.mlkit:digital-ink-recognition:19.0.0")
    // AuthorizationClient: Google Drive sync signs in through Play services (DESIGN.md §9.3).
    implementation("com.google.android.gms:play-services-auth:21.4.0")
    // Questline Plus is sold through Google Play (docs/PLUS.md).
    implementation("com.android.billingclient:billing:9.2.1")
    testImplementation("junit:junit:4.13.2")
    implementation(project(":tauri-android"))
}
