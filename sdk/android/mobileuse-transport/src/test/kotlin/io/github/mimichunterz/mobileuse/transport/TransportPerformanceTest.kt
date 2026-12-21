package io.github.mimichunterz.mobileuse.transport

import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.PerformanceConfig
import io.github.mimichunterz.mobileuse.core.PerformanceContext
import io.github.mimichunterz.mobileuse.core.PerformanceTrace
import io.github.mimichunterz.mobileuse.core.RequestContext
import io.github.mimichunterz.mobileuse.core.UiService
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.ScreenInfo
import io.github.mimichunterz.mobileuse.protocol.ScreenUnit
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import io.github.mimichunterz.mobileuse.protocol.UiLocateParams
import io.github.mimichunterz.mobileuse.protocol.UiLocateResult
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking

class TransportPerformanceTest {
    private inline fun withCapturedPerf(enabled: Boolean, block: (CopyOnWriteArrayList<String>) -> Unit) {
        val lines = CopyOnWriteArrayList<String>()
        PerformanceConfig.overrideForTest(enabled) { lines.add(it) }.use {
            block(lines)
        }
    }

    private fun parseRecords(lines: List<String>): Map<String, Map<String, Map<String, String>>> {
        val result = LinkedHashMap<String, MutableMap<String, Map<String, String>>>()
        for (line in lines) {
            val tokens = line.trim().split(Regex("\\s+"))
            if (tokens.size < 2) continue
            val kind = tokens[0]
            val fields = LinkedHashMap<String, String>()
            for (token in tokens.drop(1)) {
                val eq = token.indexOf('=')
                if (eq > 0) {
                    fields[token.substring(0, eq)] = token.substring(eq + 1)
                }
            }
            val id = fields.remove("id") ?: continue
            val entry = result.getOrPut(id) { LinkedHashMap() }
            assertTrue(kind !in entry, "Duplicate $kind record for $id: $line")
            entry[kind] = fields
        }
        return result
    }

    private fun locateRequest(id: String, localId: Int, timeoutMs: Int? = null): RpcRequest {
        val timeout = timeoutMs?.let { ""","timeoutMs":$it""" } ?: ""
        val json = """{"id":"$id","method":"${ProtocolMethods.UI_LOCATE}","params":{"localId":$localId}$timeout}"""
        return assertIs(GeneratedWireCodec.decodeMessage(json.encodeToByteArray()))
    }

    private fun treeRequest(id: String): RpcRequest {
        val json = """{"id":"$id","method":"${ProtocolMethods.UI_GET_TREE}"}"""
        return assertIs(GeneratedWireCodec.decodeMessage(json.encodeToByteArray()))
    }

    @Test
    fun rpcSessionEmitsExactlyOneRpcRecordAfterCleanupPerTerminalOutcome() = runBlocking {
        withCapturedPerf(true) { lines ->
            val slowStarted = CompletableDeferred<Unit>()
            val writeStarted = CompletableDeferred<Unit>()
            val finishWrite = CompletableDeferred<Unit>()
            val router = RpcRouter(
                object : UiService {
                    override suspend fun getTree(params: UiGetTreeParams, context: RequestContext): UiGetTreeResult =
                        UiGetTreeResult(screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0), roots = emptyList())

                    override suspend fun locate(params: UiLocateParams, context: RequestContext): UiLocateResult {
                        val perf = context.perf
                        perf?.addDecodeNs(50L)
                        return when (params.localId) {
                            1 -> LocationUnavailable("ok")
                            2 -> throw MobileUseException(ErrorCode.NOT_FOUND, "missing")
                            3 -> throw MobileUseException(ErrorCode.TIMEOUT, "Capture expired")
                            4 -> {
                                val trace = perf?.let { PerformanceTrace(it.requestId, System.nanoTime()) }
                                try {
                                    slowStarted.complete(Unit)
                                    awaitCancellation()
                                } finally {
                                    perf?.recordCapture(trace, perf.receivedAtNs, 0)
                                }
                            }
                            5 -> {
                                delay(5_000)
                                LocationUnavailable("timeout")
                            }
                            6 -> LocationUnavailable("lateCancel")
                            else -> error("unexpected")
                        }
                    }
                },
            )

            val session = RpcSession(router)
            try {
                val okPerf = PerformanceContext("r-ok", System.nanoTime(), 100L)
                session.launch(locateRequest(id = "r-ok", localId = 1), okPerf) {
                    okPerf.emitRpc(20L)
                }.join()

                val treePerf = PerformanceContext("r-tree", System.nanoTime(), 10L)
                session.launch(treeRequest(id = "r-tree"), treePerf) {
                    treePerf.emitRpc(12L)
                }.join()

                val failPerf = PerformanceContext("r-fail", System.nanoTime(), 80L)
                session.launch(locateRequest(id = "r-fail", localId = 2), failPerf) {
                    failPerf.emitRpc(15L)
                }.join()

                val timeoutPerf = PerformanceContext("r-timeout", System.nanoTime(), 60L)
                session.launch(locateRequest(id = "r-timeout", localId = 5, timeoutMs = 40), timeoutPerf) {
                    timeoutPerf.emitRpc(10L)
                }.join()

                val expiredPerf = PerformanceContext("r-expired", System.nanoTime(), 0L)
                session.launch(locateRequest(id = "r-expired", localId = 3), expiredPerf) {
                    expiredPerf.emitRpc(10L)
                }.join()

                val cancelPerf = PerformanceContext("r-cancel", System.nanoTime(), 40L)
                val cancelJob = session.launch(locateRequest(id = "r-cancel", localId = 4), cancelPerf) {
                    cancelPerf.emitRpc(10L)
                }
                slowStarted.await()
                session.cancel("r-cancel")
                cancelJob.join()

                val lateCancelPerf = PerformanceContext("r-late", System.nanoTime(), 30L)
                val lateJob = session.launch(locateRequest(id = "r-late", localId = 6), lateCancelPerf) {
                    writeStarted.complete(Unit)
                    runBlocking { finishWrite.await() }
                    lateCancelPerf.emitRpc(25L)
                }
                writeStarted.await()
                session.cancel("r-late")
                finishWrite.complete(Unit)
                lateJob.join()
            } finally {
                session.close()
            }

            val records = parseRecords(lines)
            assertEquals("ok", records["r-ok"]?.get("rpc")?.get("status"))
            assertEquals(150L, records["r-ok"]?.get("rpc")?.get("decode")?.toLong())
            assertEquals(20L, records["r-ok"]?.get("rpc")?.get("write")?.toLong())

            assertEquals("ok", records["r-tree"]?.get("rpc")?.get("status"))
            assertTrue((records["r-tree"]?.get("encode")?.get("frameBytes")?.toInt() ?: 0) > 4)

            assertEquals("error", records["r-fail"]?.get("rpc")?.get("status"))
            assertEquals("timeout", records["r-timeout"]?.get("rpc")?.get("status"))
            assertEquals("timeout", records["r-expired"]?.get("rpc")?.get("status"))
            assertEquals("cancelled", records["r-cancel"]?.get("rpc")?.get("status"))
            assertEquals("ok", records["r-late"]?.get("rpc")?.get("status"))
            assertEquals(25L, records["r-late"]?.get("rpc")?.get("write")?.toLong())

            val cancelLines = lines.filter { it.contains("id=r-cancel ") }
            assertEquals(listOf("capture", "breakdown", "rpc"), cancelLines.map { it.substringBefore(' ') })
        }
    }

    @Test
    fun disabledOverrideProducesNoPerfOutput() = runBlocking {
        withCapturedPerf(false) { lines ->
            assertEquals(false, PerformanceConfig.isEnabled())
            val router = RpcRouter(
                object : UiService {
                    override suspend fun getTree(params: UiGetTreeParams, context: RequestContext): UiGetTreeResult =
                        UiGetTreeResult(screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0), roots = emptyList())

                    override suspend fun locate(params: UiLocateParams, context: RequestContext): UiLocateResult =
                        LocationUnavailable("ok")
                },
            )
            val session = RpcSession(router)
            try {
                session.launch(locateRequest(id = "r-off", localId = 1), null) {}.join()
            } finally {
                session.close()
            }
            assertTrue(lines.isEmpty())
        }
    }
}
