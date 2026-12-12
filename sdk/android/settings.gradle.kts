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
    }
}

rootProject.name = "mobileuse-android"

include(":mobileuse-protocol")
include(":mobileuse-core")
include(":mobileuse-sdk")
include(":demo-app")
include(":mobileuse-compose")
