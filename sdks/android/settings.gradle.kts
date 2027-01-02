// GenClass for Android: the kit (:genclass) and a small example app (:harbor). Everything built here comes from
// Google's Maven and Maven Central; the kit itself has no dependency.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "genclass-android"
include(":genclass", ":harbor")
