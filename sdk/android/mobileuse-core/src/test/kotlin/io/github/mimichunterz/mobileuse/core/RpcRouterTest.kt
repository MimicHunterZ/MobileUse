package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RpcCodec
import io.github.mimichunterz.mobileuse.protocol.RpcErrorResponse
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import io.github.mimichunterz.mobileuse.protocol.RpcSuccessResponse
import io.github.mimichunterz.mobileuse.protocol.ScreenInfo
import io.github.mimichunterz.mobileuse.protocol.ScreenUnit
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import io.github.mimichunterz.mobileuse.protocol.UiLocateParams
import io.github.mimichunterz.mobileuse.protocol.UiLocateResult
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking

class RpcRouterTest {
    private class StubUiModule(
        private val onLocate: suspend (UiLocateParams) -> UiLocateResult = { LocationUnavailable("ok") },
        private val onGetTree: suspend (() -> Boolean, PerformanceContext?) -> UiGetTreeResult = { _, _ ->
            UiGetTreeResult(screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0), roots = emptyList())
        },
    ) : UiRpcModule() {
        override suspend fun locate(query: UiLocateParams): UiLocateResult = onLocate(query)

        override suspend fun getTree(callerActive: () -> Boolean, perfCtx: PerformanceContext?): UiGetTreeResult =
            onGetTree(callerActive, perfCtx)
    }

    private fun decodeRequest(
        id: String,
        method: String,
        paramsJson: String? = null,
        timeoutMs: Int? = null,
    ): RpcRequest {
        val parts = mutableListOf(""""id":"$id"""", """"method":"$method"""")
        if (paramsJson != null) parts.add(""""params":$paramsJson""")
        if (timeoutMs != null) parts.add(""""timeoutMs":$timeoutMs""")
        val json = "{${parts.joinToString(",")}}"
        return assertIs(RpcCodec.decode(json.encodeToByteArray()))
    }

    private fun locateRequest(id: String, localId: Int = 1, timeoutMs: Int? = null): RpcRequest =
        decodeRequest(id = id, method = ProtocolMethods.UI_LOCATE, paramsJson = """{"localId":$localId}""", timeoutMs = timeoutMs)

    @Test
    fun directAndEncodedRefreshShareCaptureLifetime() = runBlocking {
        val router = RpcRouter()
        val entered = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        router.register(
            StubUiModule(
                onGetTree = { callerActive, _ ->
                    ensureRequestActive(callerActive)
                    val (options, _) = currentTreeCapture()
                    if (options.includeHidden == true) {
                        entered.complete(Unit)
                        resume.await()
                    }
                    val expected = if (options.includeHidden == true) UiGetTreeParams(includeHidden = true) else UiGetTreeParams()
                    check(options == expected)
                    UiGetTreeResult(
                        screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0),
                        roots = emptyList(),
                    )
                },
            ),
            testContext(),
        )

        val method = ProtocolMethods.UI_GET_TREE
        assertIs<RpcSuccessResponse>(router.dispatch(decodeRequest("plain", method)))
        val first = async { router.dispatch(decodeRequest("first", method, """{"includeHidden":true}""")) }
        try {
            entered.await()
            val encoded = router.dispatchEncoded(decodeRequest("second", method))
            assertIs<RpcSuccessResponse>(RpcCodec.decode(encoded))
        } finally {
            resume.complete(Unit)
        }
        assertEquals(ErrorCode.TIMEOUT, assertIs<RpcErrorResponse>(first.await()).error.code)
        router.detachAll()
    }

    @Test
    fun failedAndCancelledCapturesDoNotChangePublishedSessionBindings() = runBlocking {
        val router = RpcRouter()
        val original = Any()
        val added = Any()
        val began = CompletableDeferred<Unit>()
        val screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0)
        router.register(
            StubUiModule(
                onLocate = { query ->
                    val registry = currentNodeRegistry()
                    registry.requireKnown(query.localId)
                    check(registry.resolve(query.localId) === original)
                    LocationUnavailable("max=${registry.maxIssuedId}")
                },
                onGetTree = { _, _ ->
                    val (options, registry) = currentTreeCapture()
                    val id = registry.idFor(original)
                    if (options.includeHidden == null) {
                        return@StubUiModule UiGetTreeResult(screen = screen, roots = emptyList(), maxLocalId = id)
                    }
                    registry.idFor(added)
                    if (options.includeHidden == true) {
                        began.complete(Unit)
                        awaitCancellation()
                    }
                    throw MobileUseException(ErrorCode.NOT_HITTABLE, "Detached")
                },
            ),
            testContext(),
        )

        val method = ProtocolMethods.UI_GET_TREE
        fun request(id: String, hidden: Boolean) =
            decodeRequest(id, method, """{"includeHidden":$hidden}""")
        suspend fun lookup() = router.dispatch(locateRequest("read", 1))
        fun encodedResult(response: RpcSuccessResponse): String = RpcCodec.encode(response).decodeToString()

        assertEquals(ErrorCode.STALE_REF, assertIs<RpcErrorResponse>(lookup()).error.code)
        val firstResponse = assertIs<RpcSuccessResponse>(router.dispatch(decodeRequest("first", method)))
        assertTrue(encodedResult(firstResponse).contains(""""maxLocalId":1"""))

        val failed = router.dispatch(request("failed", false))
        assertEquals(ErrorCode.NOT_HITTABLE, assertIs<RpcErrorResponse>(failed).error.code)
        assertTrue(encodedResult(assertIs(lookup())).contains(""""reason":"max=1""""))

        val cancelled = launch { router.dispatch(request("cancelled", true)) }
        began.await()
        assertTrue(encodedResult(assertIs(lookup())).contains(""""reason":"max=1""""))
        cancelled.cancel()
        cancelled.join()
        assertTrue(encodedResult(assertIs(lookup())).contains(""""reason":"max=1""""))

        for (invalid in listOf("[]", "[0]", "[-1]")) {
            val result = router.dispatch(decodeRequest("invalid", method, """{"targetIds":$invalid}"""))
            assertEquals(ErrorCode.INVALID_ARGS, assertIs<RpcErrorResponse>(result).error.code)
        }
        router.detachAll()
    }

    @Test
    fun rejectsNonPositiveTimeoutMsBeforeInvokingModule() = runBlocking {
        val router = RpcRouter()
        var invoked = false
        router.register(
            StubUiModule(
                onLocate = {
                    invoked = true
                    LocationUnavailable("ok")
                },
            ),
            testContext(),
        )

        for (badTimeout in listOf(0, -100)) {
            val response = assertIs<RpcErrorResponse>(
                router.dispatch(locateRequest(id = "bad-$badTimeout", timeoutMs = badTimeout)),
            )
            assertEquals(ErrorCode.INVALID_ARGS, response.error.code)
        }
        assertFalse(invoked)
    }

    @Test
    fun timesOutSlowRequestAndReturnsTimeoutError() = runBlocking {
        val router = RpcRouter()
        var cancelled = false
        router.register(
            StubUiModule(
                onLocate = {
                    try {
                        delay(5_000)
                        LocationUnavailable("ok")
                    } catch (e: CancellationException) {
                        cancelled = true
                        throw e
                    }
                },
            ),
            testContext(),
        )

        val response = assertIs<RpcErrorResponse>(
            router.dispatch(locateRequest(id = "slow", timeoutMs = 40)),
        )
        assertEquals(ErrorCode.TIMEOUT, response.error.code)
        assertTrue(cancelled)
    }

    @Test
    fun preservesMobileUseExceptionCode() = runBlocking {
        val router = RpcRouter()
        router.register(
            StubUiModule(
                onLocate = {
                    throw MobileUseException(ErrorCode.NOT_FOUND, "missing target")
                },
            ),
            testContext(),
        )

        val response = assertIs<RpcErrorResponse>(
            router.dispatch(locateRequest(id = "not-found")),
        )
        assertEquals(ErrorCode.NOT_FOUND, response.error.code)
        assertEquals("missing target", response.error.message)
    }

    @Test
    fun propagatesParentScopeCancellationEvenWhenSyncCheckThrowsMobileUseException() = runBlocking {
        val router = RpcRouter()
        val entered = CompletableDeferred<Unit>()
        val parentCancelled = CompletableDeferred<Unit>()
        router.register(
            StubUiModule(
                onLocate = {
                    entered.complete(Unit)
                    while (!parentCancelled.isCompleted) {
                        Thread.yield()
                    }
                    ensureRequestActive(currentCallerActive())
                    LocationUnavailable("ok")
                },
            ),
            testContext(),
        )

        var caughtCancellation = false
        val parentJob = launch(Dispatchers.Default) {
            try {
                router.dispatch(locateRequest(id = "parent-cancel"))
            } catch (e: CancellationException) {
                caughtCancellation = true
                throw e
            }
        }
        entered.await()
        parentJob.cancel()
        parentCancelled.complete(Unit)
        parentJob.join()
        assertTrue(caughtCancellation)
    }

    @Test
    fun sessionCancelsTargetedRequestWithoutAffectingSiblingRequest() = runBlocking {
        val router = RpcRouter()
        val firstStarted = CompletableDeferred<Unit>()
        val releaseSecond = CompletableDeferred<Unit>()
        val firstResponded = AtomicBoolean(false)
        val secondResponded = AtomicBoolean(false)
        router.register(
            StubUiModule(
                onLocate = { query ->
                    if (query.localId == 1) {
                        firstStarted.complete(Unit)
                        awaitCancellation()
                    }
                    releaseSecond.await()
                    LocationUnavailable("ok")
                },
            ),
            testContext(),
        )

        val session = RpcSession(router)
        try {
            val firstJob = session.launch(locateRequest(id = "req-1", localId = 1)) {
                firstResponded.set(true)
            }
            val secondJob = session.launch(locateRequest(id = "req-2", localId = 2)) {
                secondResponded.set(true)
            }

            firstStarted.await()
            session.cancel("req-1")
            firstJob.join()
            assertTrue(firstJob.isCancelled)
            assertFalse(firstResponded.get())

            releaseSecond.complete(Unit)
            secondJob.join()
            assertFalse(secondJob.isCancelled)
            assertTrue(secondResponded.get())
        } finally {
            session.close()
        }
    }

    @Test
    fun sessionLaunchRegistersSynchronouslySoImmediateCancelNeverRaces() = runBlocking {
        val router = RpcRouter()
        val responded = AtomicBoolean(false)
        router.register(
            StubUiModule(
                onLocate = {
                    delay(5_000)
                    LocationUnavailable("ok")
                },
            ),
            testContext(),
        )

        val session = RpcSession(router)
        try {
            val job = session.launch(locateRequest(id = "race-1")) {
                responded.set(true)
            }
            session.cancel("race-1")
            job.join()
            assertTrue(job.isCancelled)
            assertFalse(responded.get())
        } finally {
            session.close()
        }
    }

    @Test
    fun sessionCloseCancelsAllInFlightRequestsWithoutResponse() = runBlocking {
        val router = RpcRouter()
        val firstStarted = CompletableDeferred<Unit>()
        val secondStarted = CompletableDeferred<Unit>()
        val responded = AtomicBoolean(false)
        router.register(
            StubUiModule(
                onLocate = { query ->
                    when (query.localId) {
                        1 -> firstStarted.complete(Unit)
                        2 -> secondStarted.complete(Unit)
                    }
                    awaitCancellation()
                },
            ),
            testContext(),
        )

        val session = RpcSession(router)
        val firstJob = session.launch(locateRequest(id = "sess-1", localId = 1)) {
            responded.set(true)
        }
        val secondJob = session.launch(locateRequest(id = "sess-2", localId = 2)) {
            responded.set(true)
        }

        firstStarted.await()
        secondStarted.await()
        session.close()
        firstJob.join()
        secondJob.join()

        assertTrue(firstJob.isCancelled)
        assertTrue(secondJob.isCancelled)
        assertFalse(responded.get())
    }

    @Test
    fun preemptedSessionWithSameRequestIdDoesNotBlockNewSessionCancel() = runBlocking {
        val router = RpcRouter()
        val oldEntered = CompletableDeferred<Unit>()
        val releaseOld = CompletableDeferred<Unit>()
        val newStarted = CompletableDeferred<Unit>()
        val responses = AtomicInteger(0)
        router.register(
            StubUiModule(
                onLocate = { query ->
                    if (query.localId == 1) {
                        oldEntered.complete(Unit)
                        while (!releaseOld.isCompleted) {
                            Thread.yield()
                        }
                        ensureRequestActive(currentCallerActive())
                        LocationUnavailable("ok")
                    } else {
                        newStarted.complete(Unit)
                        awaitCancellation()
                    }
                },
            ),
            testContext(),
        )

        val oldSession = RpcSession(router)
        val newSession = RpcSession(router)
        try {
            val oldJob = oldSession.launch(locateRequest(id = "1", localId = 1)) {
                responses.incrementAndGet()
            }
            oldEntered.await()

            oldSession.close()

            val newJob = newSession.launch(locateRequest(id = "1", localId = 2)) {
                responses.incrementAndGet()
            }
            newStarted.await()
            releaseOld.complete(Unit)
            oldJob.join()

            newSession.cancel("1")
            newJob.join()

            assertTrue(oldJob.isCancelled)
            assertTrue(newJob.isCancelled)
            assertEquals(0, responses.get())
        } finally {
            oldSession.close()
            newSession.close()
        }
    }

    private fun testContext(): MobileUseContext =
        MobileUseContext(
            application = android.app.Application(),
            foregroundTracker = ForegroundTracker(),
            providers = emptyList(),
            adapters = emptyList(),
        )
}
