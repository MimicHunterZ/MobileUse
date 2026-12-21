package io.github.mimichunterz.mobileuse.core

import android.util.Log
import java.io.File
import java.lang.reflect.Method
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext

enum class PerfRpcStatus(val wireValue: String) {
    OK("ok"),
    ERROR("error"),
    TIMEOUT("timeout"),
    CANCELLED("cancelled"),
}

object PerfKeys {
    const val OWNER_VIEW: String = "view"
    const val PHASE_WINDOW_ROOTS: String = "windowRoots"
    const val PHASE_PAGES: String = "pages"

    fun providerOwner(id: String): String = "provider.$id"
}

object PerformanceConfig {
    const val TAG: String = "MobileUsePerf"
    const val PROP_ENABLED: String = "debug.mobileuse.perf"

    @Volatile
    internal var overrideEnabled: Boolean? = null

    @Volatile
    internal var sink: (String) -> Unit = ::defaultSink

    private val systemPropertyGet: Method? by lazy {
        runCatching {
            Class.forName("android.os.SystemProperties")
                .getMethod("get", String::class.java, String::class.java)
        }.getOrNull()
    }

    fun isEnabled(): Boolean {
        overrideEnabled?.let { return it }
        val raw = readSystemProperty(PROP_ENABLED) ?: return false
        return raw == "1" || raw.equals("true", ignoreCase = true)
    }

    fun emit(line: String) {
        sink(line)
    }

    fun overrideForTest(enabled: Boolean, testSink: (String) -> Unit): AutoCloseable {
        val prevOverride = overrideEnabled
        val prevSink = sink
        overrideEnabled = enabled
        sink = testSink
        return AutoCloseable {
            overrideEnabled = prevOverride
            sink = prevSink
        }
    }

    fun readMaxRssBytes(): Long {
        val status = File("/proc/self/status")
        if (!status.canRead()) return 0L
        return runCatching {
            status.useLines { lines ->
                for (line in lines) {
                    if (!line.startsWith("VmHWM:")) continue
                    val valueKb = line.substringAfter(':').trim().substringBefore(' ').toLongOrNull()
                    if (valueKb != null && valueKb > 0L) return@useLines valueKb * 1024L
                }
                0L
            }
        }.getOrDefault(0L)
    }

    private fun readSystemProperty(key: String): String? {
        val method = systemPropertyGet ?: return null
        return runCatching {
            method.invoke(null, key, "") as? String
        }.getOrNull()?.trim()
    }

    private fun defaultSink(line: String) {
        runCatching { Log.i(TAG, line) }
    }
}

class PerformanceContext internal constructor(
    val requestId: String,
    val receivedAtNs: Long,
    initialDecodeNs: Long,
    private val clock: () -> Long,
) : AbstractCoroutineContextElement(Key) {
    constructor(
        requestId: String,
        receivedAtNs: Long,
        initialDecodeNs: Long,
    ) : this(requestId, receivedAtNs, initialDecodeNs, System::nanoTime)

    private val decodeNs = AtomicLong(initialDecodeNs.coerceAtLeast(0L))
    private val emitted = AtomicBoolean(false)

    private var emitCapture: (() -> Unit)? = null
    private var encodeNs = 0L
    private var encodedFrameBytes = 0

    @Volatile
    private var status: PerfRpcStatus = PerfRpcStatus.OK

    fun addDecodeNs(durationNs: Long) {
        if (durationNs > 0L) decodeNs.addAndGet(durationNs)
    }

    fun markStatus(value: PerfRpcStatus) {
        status = value
    }

    fun recordCapture(trace: PerformanceTrace?, mainDispatchedAtNs: Long, maxLocalId: Int) {
        val end = trace?.finish() ?: clock()
        // Cancellation can prevent the initial main-thread block from ever starting.
        val capture = trace ?: PerformanceTrace(requestId, mainDispatchedAtNs) { end }
        emitCapture = { capture.emit(maxLocalId, end) }
    }

    fun recordEncode(durationNs: Long, frameBytes: Int) {
        encodeNs = durationNs
        encodedFrameBytes = frameBytes
    }

    fun emitEncode(durationNs: Long, frameBytes: Int) {
        val safeDuration = durationNs.coerceAtLeast(0L)
        val maxRssBytes = PerformanceConfig.readMaxRssBytes()
        PerformanceConfig.emit(
            "encode id=$requestId duration=$safeDuration frameBytes=$frameBytes maxRSS=$maxRssBytes",
        )
    }

    fun emitRpc(writeNs: Long) {
        emitRpc(status, writeNs)
    }

    fun emitRpc(finalStatus: PerfRpcStatus, writeNs: Long) {
        if (!emitted.compareAndSet(false, true)) return
        val totalNs = (clock() - receivedAtNs).coerceAtLeast(0L)
        val safeWriteNs = writeNs.coerceAtLeast(0L)
        emitCapture?.invoke()
        if (encodedFrameBytes > 0) emitEncode(encodeNs, encodedFrameBytes)
        PerformanceConfig.emit(
            "rpc id=$requestId status=${finalStatus.wireValue} decode=${decodeNs.get()} write=$safeWriteNs total=$totalNs",
        )
    }

    companion object Key : CoroutineContext.Key<PerformanceContext>
}

suspend fun currentPerformanceContext(): PerformanceContext? =
    currentCoroutineContext()[PerformanceContext]

@PublishedApi
internal class OwnerFrame(
    val previousOwner: String?,
    val previousMetric: String?,
)

class PerformanceTrace internal constructor(
    val requestId: String,
    mainDispatchedAtNs: Long,
    private val clock: () -> Long,
) {
    constructor(
        requestId: String,
        mainDispatchedAtNs: Long,
    ) : this(requestId, mainDispatchedAtNs, System::nanoTime)

    private val startedAtNs: Long = clock()
    val mainWaitNs: Long = (startedAtNs - mainDispatchedAtNs).coerceAtLeast(0L)

    private var activeOwner: String? = null
    private var activeMetric: String? = null
    private var activeSinceNs: Long = startedAtNs

    private val ownerNs = LinkedHashMap<String, Long>()
    private val phaseNs = LinkedHashMap<String, Long>()
    private val metricNs = mutableMapOf<String, Long>()
    private val counters = mutableMapOf<String, Int>()
    private var finished = false

    private var mainInitialNs: Long = 0L
    private var mainInitialRecorded: Boolean = false
    private var deferredRounds: Int = 0
    private var deferredTasks: Int = 0
    private var deferredFetchNs: Long = 0L
    private var deferredMainWaitNs: Long = 0L
    private var deferredMergeNs: Long = 0L
    private var longestMergeNs: Long = 0L
    private var emitted: Boolean = false

    @PublishedApi
    internal fun now(): Long = clock()

    @PublishedApi
    internal fun elapsedSince(start: Long): Long = elapsed(start, clock())

    internal fun elapsedBetween(start: Long, end: Long): Long = elapsed(start, end)

    @PublishedApi
    internal fun enterOwner(owner: String): OwnerFrame? {
        if (activeOwner == owner && activeMetric == null) return null
        val now = clock()
        flushActive(now)
        val frame = OwnerFrame(activeOwner, activeMetric)
        activeOwner = owner
        activeMetric = null
        activeSinceNs = now
        return frame
    }

    @PublishedApi
    internal fun exitOwner(frame: OwnerFrame) {
        val end = clock()
        flushActive(end)
        activeOwner = frame.previousOwner
        activeMetric = frame.previousMetric
        activeSinceNs = end
    }

    @PublishedApi
    internal fun enterOwnerMetric(name: String): String? {
        val now = clock()
        flushActive(now)
        val previous = activeMetric
        activeMetric = name
        activeSinceNs = now
        return previous
    }

    @PublishedApi
    internal fun exitOwnerMetric(previousMetric: String?) {
        val end = clock()
        flushActive(end)
        activeMetric = previousMetric
        activeSinceNs = end
    }

    @PublishedApi
    internal fun recordPhase(name: String, durationNs: Long) {
        if (durationNs <= 0L) return
        phaseNs[name] = (phaseNs[name] ?: 0L) + durationNs
    }

    @Synchronized
    fun addMetric(name: String, durationNs: Long) {
        if (finished || durationNs < 0L) return
        metricNs[name] = (metricNs[name] ?: 0L) + durationNs
    }

    fun incrementCounter(name: String) {
        incrementCounter(name, 1)
    }

    @Synchronized
    fun incrementCounter(name: String, delta: Int) {
        if (finished || delta == 0) return
        counters[name] = (counters[name] ?: 0) + delta
    }

    @Synchronized
    internal fun finish(): Long {
        finished = true
        return clock()
    }

    fun recordMainInitial() {
        if (mainInitialRecorded) return
        mainInitialRecorded = true
        mainInitialNs = elapsed(startedAtNs, clock())
    }

    internal fun recordDeferredRound(taskCount: Int) {
        deferredRounds += 1
        deferredTasks += taskCount
    }

    internal fun addDeferredFetch(durationNs: Long) {
        if (durationNs > 0L) deferredFetchNs += durationNs
    }

    internal fun addDeferredMainWait(durationNs: Long) {
        if (durationNs > 0L) deferredMainWaitNs += durationNs
    }

    internal fun addDeferredMerge(durationNs: Long) {
        if (durationNs <= 0L) return
        deferredMergeNs += durationNs
        longestMergeNs = maxOf(longestMergeNs, durationNs)
    }

    fun emit(maxLocalId: Int) = emit(maxLocalId, finish())

    internal fun emit(maxLocalId: Int, endedAtNs: Long) {
        if (emitted) return
        emitted = true
        val totalNs = elapsed(startedAtNs, endedAtNs)
        if (!mainInitialRecorded) {
            mainInitialRecorded = true
            mainInitialNs = totalNs
        }
        val mainTotalNs = mainInitialNs + deferredMergeNs

        val captureLine = buildString {
            append("capture id=").append(requestId)
            append(" total=").append(totalNs)
            append(" mainWait=").append(mainWaitNs)
            append(" mainTotal=").append(mainTotalNs)
            append(" mainInitial=").append(mainInitialNs)
            append(" mainLongest=").append(maxOf(mainInitialNs, longestMergeNs))
            append(" deferredRounds=").append(deferredRounds)
            append(" deferredTasks=").append(deferredTasks)
            append(" deferredFetch=").append(deferredFetchNs)
            append(" deferredMainWait=").append(deferredMainWaitNs)
            append(" deferredMerge=").append(deferredMergeNs)
        }

        val breakdownLine = buildString {
            append("breakdown id=").append(requestId)
            append(" total=").append(totalNs)
            append(" mainTotal=").append(mainTotalNs)
            append(' ').append(PerfKeys.PHASE_WINDOW_ROOTS).append('=').append(phaseNs[PerfKeys.PHASE_WINDOW_ROOTS] ?: 0L)
            append(' ').append(PerfKeys.OWNER_VIEW).append('=').append(ownerNs[PerfKeys.OWNER_VIEW] ?: 0L)
            for (key in ownerNs.keys.sorted()) {
                if (key == PerfKeys.OWNER_VIEW) continue
                append(' ').append(key).append('=').append(ownerNs[key] ?: 0L)
            }
            for (key in phaseNs.keys.sorted()) {
                if (key == PerfKeys.PHASE_WINDOW_ROOTS || key == PerfKeys.PHASE_PAGES) continue
                append(' ').append(key).append('=').append(phaseNs[key] ?: 0L)
            }
            append(' ').append(PerfKeys.PHASE_PAGES).append('=').append(phaseNs[PerfKeys.PHASE_PAGES] ?: 0L)
            for (key in metricNs.keys.sorted()) {
                append(' ').append(key).append('=').append(metricNs.getValue(key))
            }
            for (key in counters.keys.sorted()) {
                append(' ').append(key).append('=').append(counters.getValue(key))
            }
            append(" maxLocalId=").append(maxLocalId)
        }

        PerformanceConfig.emit(captureLine)
        PerformanceConfig.emit(breakdownLine)
    }

    private fun flushActive(now: Long) {
        val delta = elapsed(activeSinceNs, now)
        if (delta <= 0L) return
        activeOwner?.let { creditOwner(it, delta) }
        activeMetric?.let { addMetric(it, delta) }
    }

    private fun creditOwner(owner: String, durationNs: Long) {
        if (durationNs <= 0L) return
        ownerNs[owner] = (ownerNs[owner] ?: 0L) + durationNs
    }

    private fun elapsed(start: Long, end: Long): Long = if (end > start) end - start else 0L
}

inline fun <T> PerformanceTrace?.withOwner(owner: String, block: () -> T): T {
    if (this == null) return block()
    val frame = enterOwner(owner) ?: return block()
    return try {
        block()
    } finally {
        exitOwner(frame)
    }
}

inline fun <T> PerformanceTrace?.measurePhase(name: String, block: () -> T): T {
    if (this == null) return block()
    val start = now()
    return try {
        block()
    } finally {
        recordPhase(name, elapsedSince(start))
    }
}

inline fun <T> PerformanceTrace?.measureMetric(name: String, block: () -> T): T {
    if (this == null) return block()
    val start = now()
    return try {
        block()
    } finally {
        addMetric(name, elapsedSince(start))
    }
}

inline fun <T> PerformanceTrace?.measureOwnerMetric(name: String, block: () -> T): T {
    if (this == null) return block()
    val previous = enterOwnerMetric(name)
    return try {
        block()
    } finally {
        exitOwnerMetric(previous)
    }
}
