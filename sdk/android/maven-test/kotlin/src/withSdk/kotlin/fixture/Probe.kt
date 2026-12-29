package fixture

import io.github.mimichunterz.mobileuse.sdk.MobileUseSdk

// Resolving a declaration requires the consumer compiler to read SDK metadata.
fun sdkVersion(): String = MobileUseSdk.SDK_VERSION
