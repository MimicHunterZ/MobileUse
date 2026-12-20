package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RpcCodec
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import io.github.mimichunterz.mobileuse.protocol.ScreenInfo
import io.github.mimichunterz.mobileuse.protocol.ScreenUnit
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import io.github.mimichunterz.mobileuse.protocol.UiLocateParams
import io.github.mimichunterz.mobileuse.protocol.UiLocateResult
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking

class PerformanceTraceTest {
    private class StepClock(initial: Long) {
        private val current = AtomicLong(initial)
        fun now(): Long = current.get()
        fun advance(delta: Long) {
            current.addAndGet(delta)
        }
    }

    private inline fun withCapturedPerf(enabled: Boolean, block: (CopyOnWriteArrayList<String>) -> Unit) {
        val prevOverride = PerformanceConfig.overrideEnabled
        val prevSink = PerformanceConfig.sink
        val lines = CopyOnWriteArrayList<String>()
        PerformanceConfig.overrideEnabled = enabled
        PerformanceConfig.sink = { lines.add(it) }
        try {
            block(lines)
        } finally {
            PerformanceConfig.overrideEnabled = prevOverride
            PerformanceConfig.sink = prevSink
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

    private fun testContext(): MobileUseContext =
        MobileUseContext(
            application = android.app.Application(),
            foregroundTracker = ForegroundTracker(),
            providers = emptyList(),
            adapters = emptyList(),
        )

    @Test
    fun ownerStackExcludesNestedFrameworksAndPreservesInvariants() {
        withCapturedPerf(true) { lines ->
            val clock = StepClock(1_000L)
            val trace = PerformanceTrace("req-1", 800L, clock::now)

            trace.measurePhase(PerfKeys.PHASE_WINDOW_ROOTS) {
                clock.advance(50L)
            }

            trace.withOwner(PerfKeys.OWNER_VIEW) {
                clock.advance(100L)
                trace.incrementCounter("a11yNodeInfoCalls")
                trace.measureOwnerMetric("a11yNodeInfo") {
                    clock.advance(40L)
                }
                trace.withOwner(PerfKeys.providerOwner("compose")) {
                    trace.incrementCounter("composeHosts")
                    trace.measureOwnerMetric("composeCollect") {
                        clock.advance(30L)
                    }
                    trace.measureOwnerMetric("composeInterop") {
                        clock.advance(10L)
                    }
                    trace.measureOwnerMetric("composeRender") {
                        clock.advance(60L)
                        trace.withOwner(PerfKeys.OWNER_VIEW) {
                            clock.advance(80L)
                            trace.withOwner(PerfKeys.providerOwner("flutter")) {
                                clock.advance(25L)
                            }
                        }
                        clock.advance(20L)
                    }
                    trace.incrementCounter("composeNodes", 12)
                }
                clock.advance(15L)
            }

            trace.measurePhase(PerfKeys.PHASE_PAGES) {
                clock.advance(35L)
            }
            trace.recordMainInitial()
            trace.emit(maxLocalId = 42)

            val records = parseRecords(lines)["req-1"]!!
            val capture = records["capture"]!!
            val breakdown = records["breakdown"]!!

            assertEquals(200L, capture["mainWait"]!!.toLong())
            assertEquals(465L, capture["total"]!!.toLong())
            assertEquals(465L, capture["mainTotal"]!!.toLong())
            assertEquals(465L, capture["mainInitial"]!!.toLong())
            assertEquals(0L, capture["deferredRounds"]!!.toLong())
            assertEquals(capture["total"], breakdown["total"])
            assertEquals(capture["mainTotal"], breakdown["mainTotal"])

            val windowRoots = breakdown["windowRoots"]!!.toLong()
            val view = breakdown["view"]!!.toLong()
            val compose = breakdown["provider.compose"]!!.toLong()
            val flutter = breakdown["provider.flutter"]!!.toLong()
            val pages = breakdown["pages"]!!.toLong()

            assertEquals(50L, windowRoots)
            assertEquals(235L, view)
            assertEquals(120L, compose)
            assertEquals(25L, flutter)
            assertEquals(35L, pages)
            assertEquals(40L, breakdown["a11yNodeInfo"]!!.toLong())
            assertEquals(1, breakdown["a11yNodeInfoCalls"]!!.toInt())
            assertEquals(30L, breakdown["composeCollect"]!!.toLong())
            assertEquals(10L, breakdown["composeInterop"]!!.toLong())
            assertEquals(80L, breakdown["composeRender"]!!.toLong())
            assertEquals(1, breakdown["composeHosts"]!!.toInt())
            assertEquals(12, breakdown["composeNodes"]!!.toInt())
            assertEquals(42, breakdown["maxLocalId"]!!.toInt())

            assertTrue(capture["mainTotal"]!!.toLong() >= windowRoots + view + compose + flutter + pages)
            assertTrue(
                compose >= breakdown["composeCollect"]!!.toLong() +
                    breakdown["composeInterop"]!!.toLong() +
                    breakdown["composeRender"]!!.toLong(),
            )
            assertTrue(view >= breakdown["a11yNodeInfo"]!!.toLong())
        }
    }

    @Test
    fun nestedSameFrameworkDoesNotDoubleCountOwnerMetrics() {
        withCapturedPerf(true) { lines ->
            val clock = StepClock(5_000L)
            val trace = PerformanceTrace("req-nested", 4_950L, clock::now)

            trace.withOwner(PerfKeys.OWNER_VIEW) {
                trace.withOwner(PerfKeys.providerOwner("compose")) {
                    trace.measureOwnerMetric("composeCollect") { clock.advance(30L) }
                    trace.measureOwnerMetric("composeInterop") { clock.advance(10L) }
                    trace.measureOwnerMetric("composeRender") {
                        clock.advance(60L)
                        trace.withOwner(PerfKeys.OWNER_VIEW) {
                            clock.advance(40L)
                            trace.withOwner(PerfKeys.providerOwner("compose")) {
                                trace.measureOwnerMetric("composeCollect") { clock.advance(20L) }
                                trace.measureOwnerMetric("composeInterop") { clock.advance(5L) }
                                trace.measureOwnerMetric("composeRender") { clock.advance(35L) }
                            }
                        }
                        clock.advance(25L)
                    }
                }
                trace.withOwner(PerfKeys.providerOwner("flutter")) {
                    trace.measureOwnerMetric("flutterMerge") {
                        clock.advance(50L)
                        trace.withOwner(PerfKeys.OWNER_VIEW) {
                            clock.advance(15L)
                            trace.withOwner(PerfKeys.providerOwner("flutter")) {
                                clock.advance(30L)
                            }
                        }
                        clock.advance(10L)
                    }
                }
            }
            trace.recordMainInitial()
            trace.emit(maxLocalId = 30)

            val breakdown = parseRecords(lines)["req-nested"]!!["breakdown"]!!
            val view = breakdown["view"]!!.toLong()
            val compose = breakdown["provider.compose"]!!.toLong()
            val composeCollect = breakdown["composeCollect"]!!.toLong()
            val composeInterop = breakdown["composeInterop"]!!.toLong()
            val composeRender = breakdown["composeRender"]!!.toLong()
            val flutter = breakdown["provider.flutter"]!!.toLong()
            val flutterMerge = breakdown["flutterMerge"]!!.toLong()

            assertEquals(55L, view)
            assertEquals(185L, compose)
            assertEquals(50L, composeCollect)
            assertEquals(15L, composeInterop)
            assertEquals(120L, composeRender)
            assertEquals(compose, composeCollect + composeInterop + composeRender)
            assertEquals(90L, flutter)
            assertEquals(60L, flutterMerge)
            assertTrue(flutter >= flutterMerge)
        }
    }

    @Test
    fun deferredBackfillSeparatesMainThreadTimeFromAsyncWait() = runBlocking {
        withCapturedPerf(true) { lines ->
            val clock = StepClock(10_000L)
            val trace = PerformanceTrace("req-defer", 9_900L, clock::now)
            val registry = NodeRegistry()
            val ctx = SnapshotContext(registry, true, trace) { true }

            trace.withOwner(PerfKeys.OWNER_VIEW) {
                clock.advance(200L)
                trace.withOwner(PerfKeys.providerOwner("flutter")) {
                    trace.incrementCounter("flutterHosts")
                    clock.advance(30L)
                    ctx.defer(
                        fetch = {
                            clock.advance(500L)
                            trace.addMetric("flutterDecode", 120L)
                            "batch-1"
                        },
                        merge = {
                            trace.withOwner(PerfKeys.providerOwner("flutter")) {
                                trace.measureOwnerMetric("flutterMerge") {
                                    clock.advance(200L)
                                    trace.withOwner(PerfKeys.OWNER_VIEW) {
                                        clock.advance(40L)
                                    }
                                    ctx.defer(
                                        fetch = {
                                            clock.advance(150L)
                                            "batch-2"
                                        },
                                        merge = {
                                            trace.withOwner(PerfKeys.providerOwner("flutter")) {
                                                trace.measureOwnerMetric("flutterMerge") {
                                                    clock.advance(20L)
                                                }
                                            }
                                        },
                                    )
                                }
                            }
                        },
                    )
                }
            }
            trace.recordMainInitial()

            ctx.drainPendingOn(runOnMain = { block ->
                clock.advance(25L)
                block()
            })
            trace.emit(maxLocalId = 77)

            val records = parseRecords(lines)["req-defer"]!!
            val capture = records["capture"]!!
            val breakdown = records["breakdown"]!!

            val total = capture["total"]!!.toLong()
            val mainInitial = capture["mainInitial"]!!.toLong()
            val deferredFetch = capture["deferredFetch"]!!.toLong()
            val deferredMainWait = capture["deferredMainWait"]!!.toLong()
            val deferredMerge = capture["deferredMerge"]!!.toLong()
            val mainTotal = capture["mainTotal"]!!.toLong()

            assertEquals(2, capture["deferredRounds"]!!.toInt())
            assertEquals(2, capture["deferredTasks"]!!.toInt())
            assertEquals(230L, mainInitial)
            assertEquals(650L, deferredFetch)
            assertEquals(50L, deferredMainWait)
            assertEquals(260L, deferredMerge)
            assertEquals(240L, capture["mainLongest"]!!.toLong())
            assertEquals(mainInitial + deferredMerge, mainTotal)
            assertTrue(total >= mainInitial + deferredFetch + deferredMainWait + deferredMerge)

            val view = breakdown["view"]!!.toLong()
            val flutter = breakdown["provider.flutter"]!!.toLong()
            val flutterMerge = breakdown["flutterMerge"]!!.toLong()
            assertEquals(240L, view)
            assertEquals(250L, flutter)
            assertEquals(220L, flutterMerge)
            assertEquals(120L, breakdown["flutterDecode"]!!.toLong())
            assertTrue(flutter >= flutterMerge)
            assertTrue(mainTotal >= view + flutter)
        }
    }

    @Test
    fun recordsInterruptedFetchAndMainQueueWait() = runBlocking {
        withCapturedPerf(true) { lines ->
            val clock = StepClock(0L)
            val registry = NodeRegistry()
            for (stage in listOf("fetch", "queue")) {
                val trace = PerformanceTrace(stage, clock.now(), clock::now)
                val ctx = SnapshotContext(registry, true, trace) { true }
                ctx.defer(
                    fetch = {
                        clock.advance(20L)
                        if (stage == "fetch") throw MobileUseException(ErrorCode.TIMEOUT, "expired")
                    },
                    merge = { error("unexpected merge") },
                )
                trace.recordMainInitial()
                if (stage == "fetch") {
                    assertFailsWith<MobileUseException> { ctx.drainPendingOn { it() } }
                } else {
                    assertFailsWith<CancellationException> {
                        ctx.drainPendingOn {
                            clock.advance(45L)
                            throw CancellationException("cancelled in queue")
                        }
                    }
                }
                trace.emit(0)
            }
            val records = parseRecords(lines)
            assertEquals("20", records["fetch"]!!["capture"]!!["deferredFetch"])
            val queue = records["queue"]!!["capture"]!!
            assertEquals("20", queue["deferredFetch"])
            assertEquals("45", queue["deferredMainWait"])
            assertEquals("0", queue["deferredMerge"])
        }
    }

    private fun locateRequest(id: String, localId: Int, timeoutMs: Int? = null): RpcRequest {
        val timeout = timeoutMs?.let { ""","timeoutMs":$it""" } ?: ""
        val json = """{"id":"$id","method":"${ProtocolMethods.UI_LOCATE}","params":{"localId":$localId}$timeout}"""
        return assertIs(RpcCodec.decode(json.encodeToByteArray()))
    }

    @Test
    fun rpcSessionEmitsExactlyOneRpcRecordAfterCleanupPerTerminalOutcome() = runBlocking {
        withCapturedPerf(true) { lines ->
            val slowStarted = CompletableDeferred<Unit>()
            val writeStarted = CompletableDeferred<Unit>()
            val finishWrite = CompletableDeferred<Unit>()
            val router = RpcRouter()
            router.register(
                object : UiRpcModule() {
                    override suspend fun getTree(callerActive: () -> Boolean, perfCtx: PerformanceContext?): UiGetTreeResult =
                        UiGetTreeResult(screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0), roots = emptyList())

                    override suspend fun locate(query: UiLocateParams): UiLocateResult {
                        val perf = currentPerformanceContext()
                        perf?.addDecodeNs(50L)
                        return when (query.localId) {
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
                testContext(),
            )

            val session = RpcSession(router)
            try {
                val okPerf = PerformanceContext("r-ok", System.nanoTime(), 100L)
                session.launch(locateRequest(id = "r-ok", localId = 1), okPerf) {
                    okPerf.emitRpc(20L)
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
    fun cancellationBeforeInitialDispatchOnlyRecordsQueueWait() {
        withCapturedPerf(true) { lines ->
            val clock = StepClock(200L)
            val perf = PerformanceContext("queued", 0L, 10L, clock::now)
            perf.recordCapture(null, 50L, 0)
            clock.advance(25L)
            perf.emitRpc(PerfRpcStatus.CANCELLED, 0L)
            val capture = parseRecords(lines)["queued"]!!["capture"]!!
            assertEquals("150", capture["mainWait"])
            assertEquals("0", capture["total"])
            assertEquals("0", capture["mainLongest"])
        }
    }

    @Test
    fun freezesCaptureBeforeEncodingAndEmitsAfterWrite() {
        withCapturedPerf(true) { lines ->
            val clock = StepClock(100L)
            val perf = PerformanceContext("tree", 0L, 10L, clock::now)
            val trace = PerformanceTrace("tree", 50L, clock::now)
            clock.advance(80L)
            trace.recordMainInitial()
            perf.recordCapture(trace, 50L, 3)
            clock.advance(40L)
            perf.recordEncode(40L, 256)
            assertTrue(lines.isEmpty())
            clock.advance(25L)
            perf.emitRpc(25L)
            val record = parseRecords(lines)["tree"]!!
            assertEquals("80", record["capture"]!!["total"])
            assertEquals("40", record["encode"]!!["duration"])
            assertEquals("245", record["rpc"]!!["total"])
        }
    }

    @Test
    fun ignoresLateChannelReplyBetweenCaptureAndRpcCompletion() {
        withCapturedPerf(true) { lines ->
            val clock = StepClock(100L)
            val perf = PerformanceContext("late", 0L, 10L, clock::now)
            val trace = PerformanceTrace("late", 50L, clock::now)
            trace.incrementCounter("flutterHosts", 2)
            trace.addMetric("flutterChannel.1", 10L)
            clock.advance(20L)
            perf.recordCapture(trace, 50L, 2)
            clock.advance(30L)
            trace.addMetric("flutterChannel.2", 50L)
            trace.incrementCounter("flutterHosts")
            perf.emitRpc(PerfRpcStatus.TIMEOUT, 0L)
            val breakdown = parseRecords(lines)["late"]!!["breakdown"]!!
            assertEquals("2", breakdown["flutterHosts"])
            assertEquals("10", breakdown["flutterChannel.1"])
            assertTrue("flutterChannel.2" !in breakdown)
        }
    }

    @Test
    fun retainsIssuedIdsAcrossFailedMerges() = runBlocking {
        withCapturedPerf(true) { lines ->
            val registry = NodeRegistry()
            val perf = PerformanceContext("failed", System.nanoTime(), 0L)
            val trace = PerformanceTrace("failed", System.nanoTime())
            val ctx = SnapshotContext(registry, true, trace) { true }
            registry.idFor(Any())
            ctx.recordMaxLocalId()
            assertEquals(1, ctx.maxLocalId)
            ctx.defer(fetch = { Unit }, merge = {
                registry.idFor(Any())
                ctx.defer(fetch = { Unit }, merge = {
                    registry.idFor(Any())
                    throw MobileUseException(ErrorCode.TIMEOUT, "expired")
                })
            })
            assertFailsWith<MobileUseException> { ctx.drainPendingOn { it() } }
            ctx.recordMaxLocalId()
            perf.recordCapture(trace, perf.receivedAtNs, ctx.maxLocalId)
            perf.emitRpc(PerfRpcStatus.TIMEOUT, 0L)
            assertEquals("3", parseRecords(lines)["failed"]!!["breakdown"]!!["maxLocalId"])
        }
    }

    @Test
    fun disabledOverrideProducesNoPerfOutput() = runBlocking {
        withCapturedPerf(false) { lines ->
            assertEquals(false, PerformanceConfig.isEnabled())
            val router = RpcRouter()
            router.register(
                object : UiRpcModule() {
                    override suspend fun getTree(callerActive: () -> Boolean, perfCtx: PerformanceContext?): UiGetTreeResult =
                        UiGetTreeResult(screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0), roots = emptyList())

                    override suspend fun locate(query: UiLocateParams): UiLocateResult = LocationUnavailable("ok")
                },
                testContext(),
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
