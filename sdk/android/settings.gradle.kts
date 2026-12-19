pluginManagement {
    if (providers.gradleProperty("mobileuseLocateFixture").isPresent) {
        includeBuild("xml-locate-plugin")
    }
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
        if (providers.gradleProperty("flutterEngineVersion").isPresent) {
            maven("https://storage.googleapis.com/download.flutter.io") {
                content { includeGroup("io.flutter") }
            }
        }
    }
}

rootProject.name = "mobileuse-android"

include(":mobileuse-protocol")
include(":mobileuse-core")
include(":mobileuse-sdk")
include(":demo-app")
project(":demo-app").projectDir = file("../../demos/android")
include(":mobileuse-compose")

if (providers.gradleProperty("flutterEngineVersion").isPresent) include(":mobileuse-flutter")

if (providers.gradleProperty("mobileuseLocateFixture").isPresent) {
    include(":locate-fixture")
    project(":locate-fixture").projectDir = file("../../e2e/android/fixtures/locate")
}
