package io.github.mimichunterz.mobileuse.transport

import io.github.mimichunterz.mobileuse.core.EvalRequestContext
import io.github.mimichunterz.mobileuse.core.EvalService
import io.github.mimichunterz.mobileuse.core.FlutterEvalService
import io.github.mimichunterz.mobileuse.core.InputEditException
import io.github.mimichunterz.mobileuse.core.InputService
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.RequestContext
import io.github.mimichunterz.mobileuse.core.UiService
import io.github.mimichunterz.mobileuse.core.WeakEvalHandle
import io.github.mimichunterz.mobileuse.protocol.AndroidEvalParams
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalData
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseParams
import io.github.mimichunterz.mobileuse.protocol.EvalReleaseResult
import io.github.mimichunterz.mobileuse.protocol.EvalValue
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalCloseParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveParams
import io.github.mimichunterz.mobileuse.protocol.FlutterEvalResolveResult
import io.github.mimichunterz.mobileuse.protocol.InputEditErrorData
import io.github.mimichunterz.mobileuse.protocol.InputEditFailure
import io.github.mimichunterz.mobileuse.protocol.InputEditResult
import io.github.mimichunterz.mobileuse.protocol.InputFillParams
import io.github.mimichunterz.mobileuse.protocol.InputPerformEditorActionParams
import io.github.mimichunterz.mobileuse.protocol.InputTypeParams
import io.github.mimichunterz.mobileuse.protocol.LocationUnavailable
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.ProtocolConstants
import io.github.mimichunterz.mobileuse.protocol.ProtocolMethods
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect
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
    // Prepare in the calling coroutine so cancellation and competing captures are deterministic.
    private class DirectSession(private val router: RpcRouter) {
        private val state = SessionState()

        fun descriptors() = router.modules

        suspend fun dispatchEncoded(request: RpcRequest): ByteArray =
            router.dispatchEncoded(state.prepare(request, null))

        suspend fun dispatch(request: RpcRequest): RpcResponse {
            val response = assertIs<RpcResponse>(GeneratedWireCodec.decodeMessage(dispatchEncoded(request)))
            val id = when (response) {
                is RpcSuccessResponse -> response.id
                is RpcErrorResponse -> response.id
            }
            assertEquals(request.id, id)
            return response
        }

        fun close() = state.clear()
    }

    private fun RpcRouter.directSession() = DirectSession(this)

    private class StubUiService(
        private val onLocate: suspend (UiLocateParams, RequestContext) -> UiLocateResult = { _, _ ->
            LocationUnavailable("ok")
        },
        private val onGetTree: suspend (UiGetTreeParams, RequestContext) -> UiGetTreeResult = { _, _ ->
            UiGetTreeResult(screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0), roots = emptyList())
        },
    ) : UiService {
        override suspend fun locate(params: UiLocateParams, context: RequestContext): UiLocateResult =
            onLocate(params, context)

        override suspend fun getTree(params: UiGetTreeParams, context: RequestContext): UiGetTreeResult =
            onGetTree(params, context)
    }

    private class StubEvalService(
        private val onEvaluate: suspend (AndroidEvalParams, EvalRequestContext) -> EvalValue = { _, _ ->
            EvalValue(EvalData.String("ok"), emptyList())
        },
    ) : EvalService {
        override suspend fun evaluate(params: AndroidEvalParams, context: EvalRequestContext): EvalValue =
            onEvaluate(params, context)
    }

    private class StubFlutterEvalService(
        private val onResolve: suspend (FlutterEvalResolveParams) -> FlutterEvalResolveResult = {
            FlutterEvalResolveResult(
                vmServiceUri = "ws://127.0.0.1:8181/token=/ws",
                isolateId = "isolates/1",
                pinId = "pin_1",
            )
        },
    ) : FlutterEvalService {
        override suspend fun flutterResolve(
            params: FlutterEvalResolveParams,
            isActive: () -> Boolean,
            evalHandle: (Int) -> WeakEvalHandle?,
        ): FlutterEvalResolveResult = onResolve(params)

        override suspend fun flutterRelease(
            params: EvalReleaseParams,
            isActive: () -> Boolean,
        ): EvalReleaseResult = EvalReleaseResult(released = params.pinId == "pin_1")

        override fun flutterClose(params: FlutterEvalCloseParams) = Unit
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
        return assertIs(GeneratedWireCodec.decodeMessage(json.encodeToByteArray()))
    }

    private fun locateRequest(id: String, localId: Int = 1, timeoutMs: Int? = null): RpcRequest =
        decodeRequest(id = id, method = ProtocolMethods.UI_LOCATE, paramsJson = """{"localId":$localId}""", timeoutMs = timeoutMs)

    @Test
    fun descriptorsAndDispatchRespectOptionalEvalService() = runBlocking {
        val uiOnly = RpcRouter(StubUiService(), null).directSession()
        assertEquals(
            mapOf(ProtocolMethods.UI_MODULE to setOf(ProtocolMethods.UI_GET_TREE_METHOD, ProtocolMethods.UI_LOCATE_METHOD)),
            uiOnly.descriptors().associate { it.name to it.methods.toSet() },
        )
        val noEval = assertIs<RpcErrorResponse>(
            uiOnly.dispatch(
                decodeRequest(
                    id = "no-eval",
                    method = ProtocolMethods.RUNTIME_EVAL,
                    paramsJson = """{"dex":["AA=="],"target":{"kind":"unbound"},"thread":"main"}""",
                ),
            ),
        )
        assertEquals(ErrorCode.UNSUPPORTED, noEval.error.code)

        val withEval = RpcRouter(StubUiService(), StubEvalService()).directSession()
        assertEquals(
            mapOf(
                ProtocolMethods.UI_MODULE to setOf(ProtocolMethods.UI_GET_TREE_METHOD, ProtocolMethods.UI_LOCATE_METHOD),
                ProtocolMethods.RUNTIME_MODULE to setOf(ProtocolMethods.RUNTIME_EVAL_METHOD),
            ),
            withEval.descriptors().associate { it.name to it.methods.toSet() },
        )
        val evalOk = assertIs<RpcSuccessResponse>(
            withEval.dispatch(
                decodeRequest(
                    id = "eval-ok",
                    method = ProtocolMethods.RUNTIME_EVAL,
                    paramsJson = """{"dex":["AA=="],"target":{"kind":"unbound"},"thread":"main"}""",
                ),
            ),
        )
        assertEquals(EvalValue(EvalData.String("ok"), emptyList()), GeneratedWireCodec.decodeEvalValue(evalOk.result))

        val evalBad = assertIs<RpcErrorResponse>(
            withEval.dispatch(
                decodeRequest(
                    id = "eval-bad",
                    method = ProtocolMethods.RUNTIME_EVAL,
                    paramsJson = """{"dex":["AA=="],"target":{"kind":"unbound","extra":1},"thread":"main"}""",
                ),
            ),
        )
        assertEquals(ErrorCode.INVALID_ARGS, evalBad.error.code)
        assertEquals(JsonString("not_started"), evalBad.error.data?.get("execution"))

        val unsupported = assertIs<RpcErrorResponse>(
            withEval.dispatch(decodeRequest("u1", "${ProtocolMethods.UI_MODULE}.unregistered")),
        )
        assertEquals(ErrorCode.UNSUPPORTED, unsupported.error.code)

        val noFlutterResolve = assertIs<RpcErrorResponse>(
            withEval.dispatch(
                decodeRequest(
                    id = "no-flutter",
                    method = ProtocolMethods.RUNTIME_FLUTTER_RESOLVE,
                    paramsJson = """{"target":{"kind":"unbound"}}""",
                ),
            ),
        )
        assertEquals(ErrorCode.UNSUPPORTED, noFlutterResolve.error.code)

        val withFlutter = RpcRouter(StubUiService(), StubEvalService(), StubFlutterEvalService()).directSession()
        assertEquals(
            mapOf(
                ProtocolMethods.UI_MODULE to setOf(ProtocolMethods.UI_GET_TREE_METHOD, ProtocolMethods.UI_LOCATE_METHOD),
                ProtocolMethods.RUNTIME_MODULE to setOf(
                    ProtocolMethods.RUNTIME_EVAL_METHOD,
                    ProtocolMethods.RUNTIME_FLUTTER_RESOLVE_METHOD,
                    ProtocolMethods.RUNTIME_FLUTTER_RELEASE_METHOD,
                ),
            ),
            withFlutter.descriptors().associate { it.name to it.methods.toSet() },
        )
        val flutterResolveOk = assertIs<RpcSuccessResponse>(
            withFlutter.dispatch(
                decodeRequest(
                    id = "flutter-resolve",
                    method = ProtocolMethods.RUNTIME_FLUTTER_RESOLVE,
                    paramsJson = """{"target":{"kind":"unbound"}}""",
                ),
            ),
        )
        assertEquals(
            FlutterEvalResolveResult(vmServiceUri = "ws://127.0.0.1:8181/token=/ws", isolateId = "isolates/1", pinId = "pin_1"),
            GeneratedWireCodec.decodeFlutterEvalResolveResult(flutterResolveOk.result),
        )
        val callerSession = assertIs<RpcErrorResponse>(
            withFlutter.dispatch(
                decodeRequest(
                    id = "flutter-session",
                    method = ProtocolMethods.RUNTIME_FLUTTER_RESOLVE,
                    paramsJson = """{"target":{"kind":"unbound"},"session":1}""",
                ),
            ),
        )
        assertEquals(ErrorCode.INVALID_ARGS, callerSession.error.code)
        val flutterReleaseOk = assertIs<RpcSuccessResponse>(
            withFlutter.dispatch(
                decodeRequest(
                    id = "flutter-release",
                    method = ProtocolMethods.RUNTIME_FLUTTER_RELEASE,
                    paramsJson = """{"pinId":"pin_1"}""",
                ),
            ),
        )
        assertEquals(
            EvalReleaseResult(released = true),
            GeneratedWireCodec.decodeEvalReleaseResult(flutterReleaseOk.result),
        )

        val observedSessionIds = mutableListOf<Int>()
        val sessionRouter = RpcRouter(
            StubUiService(),
            StubEvalService(),
            StubFlutterEvalService(
                onResolve = { params ->
                    observedSessionIds += params.session
                    FlutterEvalResolveResult(vmServiceUri = "ws://127.0.0.1:8181/token=/ws", isolateId = "isolates/1", pinId = "pin_1")
                },
            ),
        )
        val firstSession = RpcSession(sessionRouter)
        val secondSession = RpcSession(sessionRouter)
        val firstReply = CompletableDeferred<ByteArray>()
        val secondReply = CompletableDeferred<ByteArray>()
        firstSession.launch(
            decodeRequest(
                id = "flutter-s1",
                method = ProtocolMethods.RUNTIME_FLUTTER_RESOLVE,
                paramsJson = """{"target":{"kind":"unbound"}}""",
            ),
        ) { firstReply.complete(it) }
        firstReply.await()
        secondSession.launch(
            decodeRequest(
                id = "flutter-s2",
                method = ProtocolMethods.RUNTIME_FLUTTER_RESOLVE,
                paramsJson = """{"target":{"kind":"unbound"}}""",
            ),
        ) { secondReply.complete(it) }
        secondReply.await()
        assertEquals(2, observedSessionIds.size)
        assertTrue(observedSessionIds[0] > 0)
        assertTrue(observedSessionIds[1] > observedSessionIds[0])
        firstSession.close()
        secondSession.close()

        uiOnly.close()
        withEval.close()
        withFlutter.close()
    }

    @Test
    fun inputDispatchPreservesTextAndDeliveryWithoutNeedingAnExistingTree() = runBlocking {
        val edits = mutableListOf<String>()
        val service = object : InputService {
            override suspend fun type(params: InputTypeParams, isActive: () -> Boolean): InputEditResult {
                check(isActive())
                edits.add("type:${params.text}")
                return InputEditResult
            }

            override suspend fun fill(params: InputFillParams, isActive: () -> Boolean): InputEditResult {
                check(isActive())
                edits.add("fill:${params.text}")
                return InputEditResult
            }

            override suspend fun performEditorAction(params: InputPerformEditorActionParams, isActive: () -> Boolean): InputEditResult {
                check(isActive())
                edits.add("action")
                throw InputEditException(ErrorCode.NOT_DELIVERED, "Rejected", InputEditErrorData(InputEditFailure.UNKNOWN))
            }
        }
        val router = RpcRouter(StubUiService(), null, inputService = service).directSession()
        val descriptor = router.descriptors().single { it.name == ProtocolMethods.INPUT_MODULE }
        assertEquals(
            setOf(ProtocolMethods.INPUT_TYPE_METHOD, ProtocolMethods.INPUT_FILL_METHOD, ProtocolMethods.INPUT_PERFORM_EDITOR_ACTION_METHOD),
            descriptor.methods.toSet(),
        )
        suspend fun send(method: String, params: String): RpcMessage =
            GeneratedWireCodec.decodeMessage(router.dispatchEncoded(decodeRequest("edit", method, params)))

        val typed = assertIs<RpcSuccessResponse>(send(ProtocolMethods.INPUT_TYPE, """{"text":" 空\n🙂"}"""))
        val cleared = assertIs<RpcSuccessResponse>(send(ProtocolMethods.INPUT_FILL, """{"text":""}"""))
        assertEquals(InputEditResult, GeneratedWireCodec.decodeInputEditResult(typed.result))
        assertEquals(InputEditResult, GeneratedWireCodec.decodeInputEditResult(cleared.result))
        val failed = assertIs<RpcErrorResponse>(send(ProtocolMethods.INPUT_PERFORM_EDITOR_ACTION, "{}"))
        assertEquals(ErrorCode.NOT_DELIVERED, failed.error.code)
        assertEquals(JsonString("unknown"), failed.error.data?.get("delivery"))

        for ((method, params) in listOf(
            ProtocolMethods.INPUT_TYPE to """{"text":""}""",
            ProtocolMethods.INPUT_FILL to "{}",
            ProtocolMethods.INPUT_FILL to """{"text":"abc","ref":"@1"}""",
            ProtocolMethods.INPUT_PERFORM_EDITOR_ACTION to """{"id":3}""",
        )) {
            val invalid = assertIs<RpcErrorResponse>(send(method, params))
            assertEquals(ErrorCode.INVALID_ARGS, invalid.error.code)
            assertEquals(JsonString("not_sent"), invalid.error.data?.get("delivery"))
        }
        assertEquals(listOf("type: 空\n🙂", "fill:", "action"), edits)
        router.close()
    }

    @Test
    fun concurrentRefreshesShareCaptureLifetime() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        val router = RpcRouter(
            StubUiService(
                onGetTree = { options, ctx ->
                    ctx.checkActive()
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
            null,
        ).directSession()

        val method = ProtocolMethods.UI_GET_TREE
        assertIs<RpcSuccessResponse>(router.dispatch(decodeRequest("plain", method)))
        val first = async { router.dispatch(decodeRequest("first", method, """{"includeHidden":true}""")) }
        try {
            entered.await()
            val encoded = router.dispatchEncoded(decodeRequest("second", method))
            assertIs<RpcSuccessResponse>(GeneratedWireCodec.decodeMessage(encoded))
        } finally {
            resume.complete(Unit)
        }
        assertEquals(ErrorCode.TIMEOUT, assertIs<RpcErrorResponse>(first.await()).error.code)
        router.close()
    }

    @Test
    fun locateUsesBindingsFromArrivalEvenWhenDispatchedAfterTheNextCapture() = runBlocking {
        val target = Any()
        val state = SessionState()
        val router = RpcRouter(
            StubUiService(
                onGetTree = { _, ctx ->
                    val id = ctx.registry.idFor(target)
                    UiGetTreeResult(ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0), roots = emptyList(), maxLocalId = id)
                },
                onLocate = { query, ctx ->
                    ctx.registry.requireKnown(query.localId)
                    check(ctx.registry.resolve(query.localId) === target)
                    LocationUnavailable("known")
                },
            ),
            null,
            StubFlutterEvalService(),
        )
        val refresh = decodeRequest("capture", ProtocolMethods.UI_GET_TREE)
        val capture = state.prepare(refresh, null)
        val lookup = locateRequest("before")
        val before = state.prepare(lookup, null)
        val release = decodeRequest("release", ProtocolMethods.RUNTIME_FLUTTER_RELEASE, """{"pinId":"pin_1"}""")
        val released = router.dispatchEncoded(state.prepare(release, null))
        assertIs<RpcSuccessResponse>(GeneratedWireCodec.decodeMessage(released))
        assertIs<RpcSuccessResponse>(GeneratedWireCodec.decodeMessage(router.dispatchEncoded(capture)))

        val stale = assertIs<RpcErrorResponse>(GeneratedWireCodec.decodeMessage(router.dispatchEncoded(before)))
        assertEquals(ErrorCode.STALE_REF, stale.error.code)
        val after = locateRequest("after")
        val fresh = router.dispatchEncoded(state.prepare(after, null))
        assertIs<RpcSuccessResponse>(GeneratedWireCodec.decodeMessage(fresh))
        state.clear()
    }

    @Test
    fun rejectedRefreshDoesNotSupersedePendingCapture() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        val router = RpcRouter(
            StubUiService(
                onGetTree = { _, context ->
                    entered.complete(Unit)
                    resume.await()
                    context.checkActive()
                    UiGetTreeResult(ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0), roots = emptyList())
                },
            ),
            null,
        ).directSession()
        val method = ProtocolMethods.UI_GET_TREE
        val valid = async { router.dispatch(decodeRequest("valid", method)) }
        entered.await()
        try {
            for (request in listOf(
                decodeRequest("invalid", method, """{"targetIds":[-1]}"""),
                decodeRequest("expired", method, timeoutMs = 0),
            )) {
                assertEquals(ErrorCode.INVALID_ARGS, assertIs<RpcErrorResponse>(router.dispatch(request)).error.code)
            }
        } finally {
            resume.complete(Unit)
        }
        assertIs<RpcSuccessResponse>(valid.await())
        router.close()
    }

    @Test
    fun failedCancelledAndOversizedCapturesDoNotChangePublishedSessionBindings() = runBlocking {
        val original = Any()
        val added = Any()
        val began = CompletableDeferred<Unit>()
        val screen = ScreenInfo(100, 200, ScreenUnit.PX, 1.0, 0)
        val router = RpcRouter(
            StubUiService(
                onLocate = { query, ctx ->
                    ctx.registry.requireKnown(query.localId)
                    check(ctx.registry.resolve(query.localId) === original)
                    LocationUnavailable("max=${ctx.registry.maxIssuedId}")
                },
                onGetTree = { options, ctx ->
                    val id = ctx.registry.idFor(original)
                    if (options.afterInput == true) {
                        val extraId = ctx.registry.idFor(added)
                        val hugeText = "x".repeat(ProtocolConstants.MAX_FRAME_BYTES + 1024)
                        return@StubUiService UiGetTreeResult(
                            screen = screen,
                            maxLocalId = extraId,
                            roots = listOf(
                                RawNode(
                                    id = extraId,
                                    className = "Huge",
                                    simpleName = "Huge",
                                    text = hugeText,
                                    bounds = Rect(0.0, 0.0, 1.0, 1.0),
                                    state = NodeState(enabled = true),
                                    actions = emptyList(),
                                    origin = "view",
                                ),
                            ),
                        )
                    }
                    if (options.includeHidden == null) {
                        return@StubUiService UiGetTreeResult(screen = screen, roots = emptyList(), maxLocalId = id)
                    }
                    ctx.registry.idFor(added)
                    if (options.includeHidden == true) {
                        began.complete(Unit)
                        awaitCancellation()
                    }
                    throw MobileUseException(ErrorCode.NOT_HITTABLE, "Detached")
                },
            ),
            null,
        ).directSession()

        val method = ProtocolMethods.UI_GET_TREE
        fun request(id: String, hidden: Boolean) =
            decodeRequest(id, method, """{"includeHidden":$hidden}""")
        suspend fun lookup() = router.dispatch(locateRequest("read", 1))
        fun encodedResult(response: RpcSuccessResponse): String =
            GeneratedWireCodec.encodeMessage(response).decodeToString()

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

        val oversized = router.dispatchEncoded(decodeRequest("oversized", method, """{"afterInput":true}"""))
        assertTrue(oversized.size > ProtocolConstants.MAX_FRAME_BYTES)
        assertTrue(encodedResult(assertIs(lookup())).contains(""""reason":"max=1""""))

        for (invalid in listOf("[]", "[0]", "[-1]")) {
            val result = router.dispatch(decodeRequest("invalid", method, """{"targetIds":$invalid}"""))
            assertEquals(ErrorCode.INVALID_ARGS, assertIs<RpcErrorResponse>(result).error.code)
        }
        router.close()
    }

    @Test
    fun rejectsNonPositiveTimeoutMsBeforeInvokingService() = runBlocking {
        var invoked = false
        val router = RpcRouter(
            StubUiService(
                onLocate = { _, _ ->
                    invoked = true
                    LocationUnavailable("ok")
                },
            ),
            null,
        ).directSession()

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
        var cancelled = false
        val router = RpcRouter(
            StubUiService(
                onLocate = { _, _ ->
                    try {
                        delay(5_000)
                        LocationUnavailable("ok")
                    } catch (e: CancellationException) {
                        cancelled = true
                        throw e
                    }
                },
            ),
            null,
        ).directSession()

        val response = assertIs<RpcErrorResponse>(
            router.dispatch(locateRequest(id = "slow", timeoutMs = 40)),
        )
        assertEquals(ErrorCode.TIMEOUT, response.error.code)
        assertTrue(cancelled)
    }

    @Test
    fun preservesMobileUseExceptionCode() = runBlocking {
        val router = RpcRouter(
            StubUiService(
                onLocate = { _, _ ->
                    throw MobileUseException(ErrorCode.NOT_FOUND, "missing target")
                },
            ),
            null,
        ).directSession()

        val response = assertIs<RpcErrorResponse>(
            router.dispatch(locateRequest(id = "not-found")),
        )
        assertEquals(ErrorCode.NOT_FOUND, response.error.code)
        assertEquals("missing target", response.error.message)
    }

    @Test
    fun propagatesParentScopeCancellationEvenWhenSyncCheckThrowsMobileUseException() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val parentCancelled = CompletableDeferred<Unit>()
        val router = RpcRouter(
            StubUiService(
                onLocate = { _, ctx ->
                    entered.complete(Unit)
                    while (!parentCancelled.isCompleted) {
                        Thread.yield()
                    }
                    ctx.checkActive()
                    LocationUnavailable("ok")
                },
            ),
            null,
        ).directSession()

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
        val firstStarted = CompletableDeferred<Unit>()
        val releaseSecond = CompletableDeferred<Unit>()
        val firstResponded = AtomicBoolean(false)
        val secondResponded = AtomicBoolean(false)
        val router = RpcRouter(
            StubUiService(
                onLocate = { query, _ ->
                    if (query.localId == 1) {
                        firstStarted.complete(Unit)
                        awaitCancellation()
                    }
                    releaseSecond.await()
                    LocationUnavailable("ok")
                },
            ),
            null,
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
        val responded = AtomicBoolean(false)
        val router = RpcRouter(
            StubUiService(
                onLocate = { _, _ ->
                    delay(5_000)
                    LocationUnavailable("ok")
                },
            ),
            null,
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
        val firstStarted = CompletableDeferred<Unit>()
        val secondStarted = CompletableDeferred<Unit>()
        val responded = AtomicBoolean(false)
        val router = RpcRouter(
            StubUiService(
                onLocate = { query, _ ->
                    when (query.localId) {
                        1 -> firstStarted.complete(Unit)
                        2 -> secondStarted.complete(Unit)
                    }
                    awaitCancellation()
                },
            ),
            null,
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
        val oldEntered = CompletableDeferred<Unit>()
        val releaseOld = CompletableDeferred<Unit>()
        val newStarted = CompletableDeferred<Unit>()
        val responses = AtomicInteger(0)
        val router = RpcRouter(
            StubUiService(
                onLocate = { query, ctx ->
                    if (query.localId == 1) {
                        oldEntered.complete(Unit)
                        while (!releaseOld.isCompleted) {
                            Thread.yield()
                        }
                        ctx.checkActive()
                        LocationUnavailable("ok")
                    } else {
                        newStarted.complete(Unit)
                        awaitCancellation()
                    }
                },
            ),
            null,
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
}
