package io.github.mimichunterz.mobileuse.protocol

public const val ACTION_PARAMS_EXT_KEY: String = "actionParams"

public fun ActionParams.toExtEntry(): Pair<String, JsonObject> = ACTION_PARAMS_EXT_KEY to toJson()
