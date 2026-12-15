package io.github.mimichunterz.mobileuse.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

object MainThread {
    suspend fun <T> run(block: () -> T): T =
        withContext(Dispatchers.Main.immediate) { block() }
}
