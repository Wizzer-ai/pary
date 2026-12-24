plugins {
    id("com.android.application")
}

val paryStoreFile = file("../keystore/pary.p12")
val paryStorePassword = System.getenv("PARY_STORE_PASSWORD") ?: ""
val paryKeyPassword = System.getenv("PARY_KEY_PASSWORD") ?: paryStorePassword
val paryVersionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toIntOrNull() ?: 1

android {
    namespace = "com.wizzer.pary"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.wizzer.pary"
        minSdk = 24
        targetSdk = 34
        versionCode = paryVersionCode
        versionName = "1.0.$paryVersionCode"
    }

    signingConfigs {
        create("pary") {
            storeFile = paryStoreFile
            storePassword = paryStorePassword
            keyAlias = "pary"
            keyPassword = paryKeyPassword
            storeType = "PKCS12"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (paryStoreFile.exists() && paryStorePassword.isNotEmpty()) {
                signingConfig = signingConfigs.getByName("pary")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // FileProvider нужен, чтобы передать скачанный APK системному установщику.
    implementation("androidx.core:core:1.13.1")
}
