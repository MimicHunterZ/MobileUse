package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking

class PerformanceTraceTest {
    private class StepClock(initial: Long) {
        private val current = AtomicLong(initial)
        fun now(): Long = current.get()
        fun advance(delta: Long) {
            current.addAndGet(delta)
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

    @Test
    fun preservesFieldOrderAndRestoresTheOuterMetricAfterFailure() {
        val lines = mutableListOf<String>()
        val clock = StepClock(500L)
        val trace = PerformanceTrace("order", 475L, clock::now, lines::add)
        trace.recordMainInitial()
        trace.withOwner("view") {
            trace.measureOwnerMetric("outer") {
                clock.advance(10L)
                assertFailsWith<IllegalStateException> {
                    trace.withOwner("provider.z") {
                        trace.measureOwnerMetric("inner") {
                            clock.advance(5L)
                            error("not available")
                        }
                    }
                }
                trace.withOwner("view") { clock.advance(3L) }
                clock.advance(4L)
            }
        }
        trace.withOwner("provider.a") { clock.advance(2L) }
        trace.measurePhase("other") { clock.advance(6L) }
        trace.incrementCounter("zCount", 3)
        trace.incrementCounter("aCount")
        trace.recordMainInitial()
        trace.emit(42)
        trace.emit(23)
        assertEquals(2, lines.size)
        assertEquals(
            "breakdown id=order total=30 mainTotal=0 windowRoots=0 view=17 " +
                "provider.a=2 provider.z=5 other=6 pages=0 inner=5 outer=14 aCount=1 zCount=3 maxLocalId=42",
            lines.last(),
        )
    }

    @Test
    fun ownerStackExcludesNestedFrameworksAndPreservesInvariants() {
        val lines = CopyOnWriteArrayList<String>()
        val clock = StepClock(1_000L)
        val trace = PerformanceTrace("req-1", 800L, clock::now, lines::add)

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

    @Test
    fun nestedSameFrameworkDoesNotDoubleCountOwnerMetrics() {
        val lines = CopyOnWriteArrayList<String>()
        val clock = StepClock(5_000L)
        val trace = PerformanceTrace("req-nested", 4_950L, clock::now, lines::add)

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

    @Test
    fun deferredBackfillSeparatesMainThreadTimeFromAsyncWait() = runBlocking {
        val lines = CopyOnWriteArrayList<String>()
        val clock = StepClock(10_000L)
        val trace = PerformanceTrace("req-defer", 9_900L, clock::now, lines::add)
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

    @Test
    fun recordsInterruptedFetchAndMainQueueWait() = runBlocking {
        val lines = CopyOnWriteArrayList<String>()
        val clock = StepClock(0L)
        val registry = NodeRegistry()
        for (stage in listOf("fetch", "queue")) {
            val trace = PerformanceTrace(stage, clock.now(), clock::now, lines::add)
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

    @Test
    fun cancellationBeforeInitialDispatchOnlyRecordsQueueWait() {
        val lines = CopyOnWriteArrayList<String>()
        val clock = StepClock(200L)
        val perf = PerformanceContext("queued", 0L, 10L, clock::now, lines::add)
        perf.recordCapture(null, 50L, 0)
        clock.advance(25L)
        perf.emitRpc(PerfRpcStatus.CANCELLED, 0L)
        val capture = parseRecords(lines)["queued"]!!["capture"]!!
        assertEquals("150", capture["mainWait"])
        assertEquals("0", capture["total"])
        assertEquals("0", capture["mainLongest"])
    }

    @Test
    fun freezesCaptureBeforeEncodingAndEmitsAfterWrite() {
        val lines = CopyOnWriteArrayList<String>()
        val clock = StepClock(100L)
        val perf = PerformanceContext("tree", 0L, 10L, clock::now, lines::add)
        val trace = perf.createTrace(50L)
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

    @Test
    fun ignoresLateChannelReplyBetweenCaptureAndRpcCompletion() {
        val lines = CopyOnWriteArrayList<String>()
        val clock = StepClock(100L)
        val perf = PerformanceContext("late", 0L, 10L, clock::now, lines::add)
        val trace = perf.createTrace(50L)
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

    @Test
    fun retainsIssuedIdsAcrossFailedMerges() = runBlocking {
        val lines = CopyOnWriteArrayList<String>()
        val registry = NodeRegistry()
        val perf = PerformanceContext("failed", System.nanoTime(), 0L, sink = lines::add)
        val trace = perf.createTrace(System.nanoTime())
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
