package io.github.mimichunterz.mobileuse.core

import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.JsonArray
import io.github.mimichunterz.mobileuse.protocol.JsonBool
import io.github.mimichunterz.mobileuse.protocol.JsonNumber
import io.github.mimichunterz.mobileuse.protocol.JsonString
import io.github.mimichunterz.mobileuse.protocol.JsonValue
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RpcCodec
import io.github.mimichunterz.mobileuse.protocol.RpcErrorResponse
import io.github.mimichunterz.mobileuse.protocol.RpcRequest
import io.github.mimichunterz.mobileuse.protocol.RpcSuccessResponse
import io.github.mimichunterz.mobileuse.protocol.ScreenInfo
import io.github.mimichunterz.mobileuse.protocol.ScreenUnit
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeResult
import io.github.mimichunterz.mobileuse.protocol.asResponse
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
    private class ProbeModule(
        private val onHandle: suspend (String, Map<String, JsonValue>) -> JsonValue,
    ) : MobileUseModule {
        override val name: String = "probe"
        override val version: Int = 1
        override val methods: List<String> = listOf("run")

        override suspend fun handle(
            requestId: String,
            method: String,
            params: Map<String, JsonValue>,
        ): RpcSuccessResponse = RpcSuccessResponse(requestId, onHandle(method, params))
    }

    @Test
    fun directAndEncodedRefreshShareCaptureLifetime() = runBlocking {
        val router = RpcRouter()
        val entered = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        val firstParams = mapOf("includeHidden" to JsonBool(true))
        router.register(object : MobileUseModule {
            override val name = ProtocolMethods.UI_MODULE
            override val version = 1
            override val methods = listOf(ProtocolMethods.UI_GET_TREE_METHOD)

            override suspend fun handle(
                requestId: String,
                method: String,
                params: Map<String, JsonValue>,
            ): RpcSuccessResponse {
                ensureRequestActive(currentCallerActive())
                if (params == firstParams) {
                    entered.complete(Unit)
                    resume.await()
                }
                val (options, _) = currentTreeCapture()
                val expected = if (params == firstParams) UiGetTreeParams(includeHidden = true) else UiGetTreeParams()
                check(options == expected)
                return UiGetTreeResult(
                    screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0),
                    roots = emptyList(),
                ).asResponse(requestId)
            }
        }, testContext())

        val method = ProtocolMethods.UI_GET_TREE
        assertIs<RpcSuccessResponse>(router.dispatch(RpcRequest("plain", method)))
        val first = async { router.dispatch(RpcRequest("first", method, firstParams)) }
        try {
            entered.await()
            val encoded = router.dispatchEncoded(RpcRequest("second", method))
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
        router.register(object : MobileUseModule {
            override val name = ProtocolMethods.UI_MODULE
            override val version = 1
            override val methods = listOf(ProtocolMethods.UI_GET_TREE_METHOD, ProtocolMethods.UI_LOCATE_METHOD)

            override suspend fun handle(
                requestId: String,
                method: String,
                params: Map<String, JsonValue>,
            ): RpcSuccessResponse {
                if (method == ProtocolMethods.UI_LOCATE_METHOD) {
                    val registry = currentNodeRegistry()
                    registry.requireKnown(1)
                    check(registry.resolve(1) === original)
                    return RpcSuccessResponse(requestId, JsonNumber.of(registry.maxIssuedId))
                }
                val (options, registry) = currentTreeCapture()
                val id = registry.idFor(original)
                if (options.includeHidden == null) return RpcSuccessResponse(requestId, JsonNumber.of(id))
                registry.idFor(added)
                if (options.includeHidden == true) {
                    began.complete(Unit)
                    awaitCancellation()
                }
                throw MobileUseException(ErrorCode.NOT_HITTABLE, "Detached")
            }
        }, testContext())

        val method = ProtocolMethods.UI_GET_TREE
        fun request(id: String, hidden: Boolean) =
            RpcRequest(id, method, mapOf("includeHidden" to JsonBool(hidden)))
        suspend fun lookup() = router.dispatch(RpcRequest("read", ProtocolMethods.UI_LOCATE))
        assertEquals(ErrorCode.STALE_REF, assertIs<RpcErrorResponse>(lookup()).error.code)
        assertEquals(JsonNumber.of(1), assertIs<RpcSuccessResponse>(router.dispatch(RpcRequest("first", method))).result)
        val failed = router.dispatch(request("failed", false))
        assertEquals(ErrorCode.NOT_HITTABLE, assertIs<RpcErrorResponse>(failed).error.code)
        assertEquals(JsonNumber.of(1), assertIs<RpcSuccessResponse>(lookup()).result)
        val cancelled = launch { router.dispatch(request("cancelled", true)) }
        began.await()
        assertEquals(JsonNumber.of(1), assertIs<RpcSuccessResponse>(lookup()).result)
        cancelled.cancel()
        cancelled.join()
        assertEquals(JsonNumber.of(1), assertIs<RpcSuccessResponse>(lookup()).result)
        for (invalid in listOf(emptyList(), listOf(0), listOf(-1))) {
            val result = router.dispatch(
                RpcRequest("invalid", method, mapOf("targetIds" to JsonArray(invalid.map(JsonNumber::of)))),
            )
            assertEquals(ErrorCode.INVALID_ARGS, assertIs<RpcErrorResponse>(result).error.code)
        }
        router.detachAll()
    }

    @Test
    fun rejectsNonPositiveTimeoutMsBeforeInvokingModule() = runBlocking {
        val router = RpcRouter()
        var invoked = false
        router.register(
            ProbeModule { _, _ ->
                invoked = true
                JsonNumber.of(1)
            },
            testContext(),
        )

        for (badTimeout in listOf(0, -100)) {
            val response = assertIs<RpcErrorResponse>(
                router.dispatch(RpcRequest(id = "bad-$badTimeout", method = "probe.run", timeoutMs = badTimeout)),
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
            ProbeModule { _, _ ->
                try {
                    delay(5_000)
                    JsonNumber.of(1)
                } catch (e: CancellationException) {
                    cancelled = true
                    throw e
                }
            },
            testContext(),
        )

        val response = assertIs<RpcErrorResponse>(
            router.dispatch(RpcRequest(id = "slow", method = "probe.run", timeoutMs = 40)),
        )
        assertEquals(ErrorCode.TIMEOUT, response.error.code)
        assertTrue(cancelled)
    }

    @Test
    fun preservesMobileUseExceptionCode() = runBlocking {
        val router = RpcRouter()
        router.register(
            ProbeModule { _, _ ->
                throw MobileUseException(ErrorCode.NOT_FOUND, "missing target")
            },
            testContext(),
        )

        val response = assertIs<RpcErrorResponse>(
            router.dispatch(RpcRequest(id = "not-found", method = "probe.run")),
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
            ProbeModule { _, _ ->
                entered.complete(Unit)
                while (!parentCancelled.isCompleted) {
                    Thread.yield()
                }
                ensureRequestActive(currentCallerActive())
                JsonNumber.of(1)
            },
            testContext(),
        )

        var caughtCancellation = false
        val parentJob = launch(Dispatchers.Default) {
            try {
                router.dispatch(RpcRequest(id = "parent-cancel", method = "probe.run"))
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
            ProbeModule { _, params ->
                if ((params["tag"] as? JsonString)?.value == "first") {
                    firstStarted.complete(Unit)
                    awaitCancellation()
                }
                releaseSecond.await()
                JsonNumber.of(42)
            },
            testContext(),
        )

        val session = RpcSession(router)
        try {
            val firstJob = session.launch(
                RpcRequest(id = "req-1", method = "probe.run", params = mapOf("tag" to JsonString("first"))),
            ) { firstResponded.set(true) }
            val secondJob = session.launch(
                RpcRequest(id = "req-2", method = "probe.run", params = mapOf("tag" to JsonString("second"))),
            ) { secondResponded.set(true) }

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
            ProbeModule { _, _ ->
                delay(5_000)
                JsonNumber.of(1)
            },
            testContext(),
        )

        val session = RpcSession(router)
        try {
            val job = session.launch(RpcRequest(id = "race-1", method = "probe.run")) {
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
            ProbeModule { _, params ->
                when ((params["tag"] as? JsonString)?.value) {
                    "first" -> firstStarted.complete(Unit)
                    "second" -> secondStarted.complete(Unit)
                }
                awaitCancellation()
            },
            testContext(),
        )

        val session = RpcSession(router)
        val firstJob = session.launch(
            RpcRequest(id = "sess-1", method = "probe.run", params = mapOf("tag" to JsonString("first"))),
        ) { responded.set(true) }
        val secondJob = session.launch(
            RpcRequest(id = "sess-2", method = "probe.run", params = mapOf("tag" to JsonString("second"))),
        ) { responded.set(true) }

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
            ProbeModule { _, params ->
                if ((params["session"] as? JsonString)?.value == "old") {
                    oldEntered.complete(Unit)
                    while (!releaseOld.isCompleted) {
                        Thread.yield()
                    }
                    ensureRequestActive(currentCallerActive())
                    JsonNumber.of(1)
                } else {
                    newStarted.complete(Unit)
                    awaitCancellation()
                }
            },
            testContext(),
        )

        val oldSession = RpcSession(router)
        val newSession = RpcSession(router)
        try {
            val oldJob = oldSession.launch(
                RpcRequest(id = "1", method = "probe.run", params = mapOf("session" to JsonString("old"))),
            ) { responses.incrementAndGet() }
            oldEntered.await()

            oldSession.close()

            val newJob = newSession.launch(
                RpcRequest(id = "1", method = "probe.run", params = mapOf("session" to JsonString("new"))),
            ) { responses.incrementAndGet() }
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
