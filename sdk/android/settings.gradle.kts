pluginManagement {
    repositories {
        google()
        gradlePluginPortal()
        mavenCentral()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        exclusiveContent {
            forRepository { maven("https://storage.googleapis.com/download.flutter.io") }
            filter { includeGroup("io.flutter") }
        }
    }
}

rootProject.name = "mobileuse-android"

include(":mobileuse-protocol")
include(":mobileuse-core")
include(":mobileuse-transport")
include(":mobileuse-sdk")
include(":demo-app")
project(":demo-app").projectDir = file("../../demos/android")
include(":mobileuse-compose")
include(":mobileuse-flutter")
