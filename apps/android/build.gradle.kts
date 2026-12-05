// Plugin versions for the whole build (gradle/libs.versions.toml); each module applies what it needs.
plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.compose) apply false
}
