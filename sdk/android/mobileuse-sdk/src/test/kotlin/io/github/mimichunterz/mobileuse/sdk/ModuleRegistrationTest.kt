package io.github.mimichunterz.mobileuse.sdk

import android.app.Application
import android.content.pm.ApplicationInfo
import io.github.mimichunterz.mobileuse.core.EvalRequestContext
import io.github.mimichunterz.mobileuse.core.ForegroundTracker
import io.github.mimichunterz.mobileuse.core.MobileUseContext
import io.github.mimichunterz.mobileuse.core.MobileUseException
import io.github.mimichunterz.mobileuse.core.NodeRegistry
import io.github.mimichunterz.mobileuse.core.RequestContext
import io.github.mimichunterz.mobileuse.core.SessionObjects
import io.github.mimichunterz.mobileuse.protocol.AndroidEvalParams
import io.github.mimichunterz.mobileuse.protocol.ErrorCode
import io.github.mimichunterz.mobileuse.protocol.EvalErrorData
import io.github.mimichunterz.mobileuse.protocol.EvalExecution
import io.github.mimichunterz.mobileuse.protocol.EvalNode
import io.github.mimichunterz.mobileuse.protocol.EvalThread
import io.github.mimichunterz.mobileuse.protocol.UiGetTreeParams
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.coroutines.runBlocking

class ModuleRegistrationTest {
    @Test
    fun nonDebuggableHostSkipsInitializationBeforeForegroundTracking() {
        val app = object : Application() {
            override fun getApplicationInfo() = ApplicationInfo().apply {
                flags = ApplicationInfo.FLAG_HAS_CODE
            }

            override fun registerActivityLifecycleCallbacks(callback: ActivityLifecycleCallbacks) {
                error("A non-debuggable host must not install the UI tracker")
            }
        }
        MobileUseSdk.init(app)
    }

    @Test
    fun typedUiAndEvalServicesValidateActiveCallerAndNodeIdsWithoutMainThread() = runBlocking {
        val ctx = MobileUseContext(
            application = Application(),
            foregroundTracker = ForegroundTracker(),
            providers = emptyList(),
            adapters = emptyList(),
        )
        val uiService = UiModule(ctx)
        val evalService = EvalModule(ctx, uiService)

        val cancelledTree = assertFailsWith<MobileUseException> {
            uiService.getTree(
                UiGetTreeParams(),
                RequestContext(NodeRegistry(), isActive = { false }),
            )
        }
        assertEquals(ErrorCode.TIMEOUT, cancelledTree.code)

        val unknownTree = assertFailsWith<MobileUseException> {
            uiService.getTree(
                UiGetTreeParams(targetIds = listOf(1)),
                RequestContext(NodeRegistry(), isActive = { true }),
            )
        }
        assertEquals(ErrorCode.STALE_REF, unknownTree.code)

        val expiredTarget = assertFailsWith<MobileUseException> {
            uiService.getTree(
                UiGetTreeParams(targetIds = listOf(1)),
                RequestContext(NodeRegistry(), isActive = { false }),
            )
        }
        assertEquals(ErrorCode.TIMEOUT, expiredTarget.code)

        val invalidEvalNode = assertFailsWith<MobileUseException> {
            evalService.evaluate(
                AndroidEvalParams(
                    dex = listOf("AA=="),
                    target = EvalNode(localId = 0),
                    thread = EvalThread.WORKER,
                ),
                EvalRequestContext(NodeRegistry(), SessionObjects(), isActive = { true }),
            )
        }
        assertEquals(ErrorCode.INVALID_ARGS, invalidEvalNode.code)
        assertEquals(EvalErrorData(EvalExecution.NOT_STARTED), invalidEvalNode.data)

        val cancelledEval = assertFailsWith<MobileUseException> {
            evalService.evaluate(
                AndroidEvalParams(
                    dex = listOf("AA=="),
                    target = EvalNode(localId = 1),
                    thread = EvalThread.WORKER,
                ),
                EvalRequestContext(NodeRegistry(), SessionObjects(), isActive = { false }),
            )
        }
        assertEquals(ErrorCode.TIMEOUT, cancelledEval.code)
        assertEquals(EvalErrorData(EvalExecution.NOT_STARTED), cancelledEval.data)
    }
}
