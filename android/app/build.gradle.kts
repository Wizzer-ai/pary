plugins {
    id("com.android.application")
}

val paryStoreFile = file("../keystore/pary.p12")
val paryStorePassword = System.getenv("PARY_STORE_PASSWORD") ?: ""
val paryKeyPassword = System.getenv("PARY_KEY_PASSWORD") ?: paryStorePassword
val paryVersionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toIntOrNull() ?: 1

android {
    namespace = "com.wizzer.pary"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.wizzer.pary"
        minSdk = 24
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

    // Два варианта сборки из одного кода:
    //   sideload — APK с сайта: фоновые геозоны и обновление APK из приложения;
    //   play     — сборка для Google Play: targetSdk 36, без установки APK,
    //              без фоновой геолокации и без запроса исключения из оптимизации батареи.
    flavorDimensions += "dist"
    productFlavors {
        create("sideload") {
            dimension = "dist"
            targetSdk = 34
            buildConfigField("boolean", "PLAY_BUILD", "false")
        }
        create("play") {
            dimension = "dist"
            targetSdk = 36
            buildConfigField("boolean", "PLAY_BUILD", "true")
        }
    }

    buildFeatures {
        buildConfig = true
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
    // FileProvider (передача APK системному установщику в сборке с сайта) и
    // WindowCompat/WindowInsetsCompat для edge-to-edge в сборке для Google Play.
    implementation("androidx.core:core:1.13.1")
}
