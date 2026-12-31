import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { compileKotlin } from "./kotlin.ts";
import { evalHelpersSource, snippetPackage } from "./kotlin-helpers.ts";
import { androidToolchain } from "./toolchain.ts";

async function detectToolchain() {
  try {
    return await androidToolchain(new AbortController().signal);
  } catch {
    return undefined;
  }
}

const toolchain = await detectToolchain();

async function runJava(args: string[]): Promise<{ status: number | null; output: string }> {
  const chunks: Buffer[] = [];
  const status = await new Promise<number | null>((resolve, reject) => {
    const child = spawn("java", args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", reject);
    child.once("close", resolve);
  });
  return { status, output: Buffer.concat(chunks).toString() };
}

it.skipIf(!toolchain)(
  "compiles EvalHelpers and aliased snippets with real kotlinc 2.0.21 and D8 (--min-api 24)",
  async () => {
    const snippet = `import android.os.Build as String
import android.os.Looper

fun localLen(value: Any) = call(value, "length")

val cls = clazz("java.lang.String")
val len = localLen("mobileuse")
val parsed = callStatic("java.lang.Integer", "parseInt", "42")
val summary = inspect(app, 1)
val sigs = methods(String::class.java, "get")
val worker = onWorker { Looper.myLooper() != Looper.getMainLooper() }
val main = onMain { Looper.myLooper() == Looper.getMainLooper() }
listOf(cls.name, len, parsed, summary["type"], sigs.size, worker, main, String.VERSION.SDK_INT)
`;
    const compiled = await compileKotlin(snippet, new AbortController().signal);
    expect(compiled.dex.length).toBeGreaterThan(0);

    // Regression: statement-ending snippets (assignment, branchless if, loop, bare return) and EvalScope alias
    for (const stmtSnippet of [
      "import android.os.Build as EvalScope\nvar x = 0\nx = EvalScope.VERSION.SDK_INT",
      "var flag = true\nif (flag) { flag = false }",
      "var sum = 0\nfor (i in 1..3) { sum += i }",
      'if (app.packageName.isNotEmpty()) return "early"\n"late"',
    ]) {
      const ok = await compileKotlin(stmtSnippet, new AbortController().signal);
      expect(ok.dex.length).toBeGreaterThan(0);
    }

    const androidxErr = await compileKotlin(
      "import android.os.Build\n\nval x = androidx.recyclerview.widget.RecyclerView::class.java\nx",
      new AbortController().signal,
      undefined,
      "/tmp/check.kt",
    ).catch((e: unknown) => e);
    expect(androidxErr).toBeInstanceOf(Error);
    if (!(androidxErr instanceof Error)) throw new Error("Expected COMPILE_ERROR");
    expect(androidxErr).toMatchObject({
      code: "COMPILE_ERROR",
      message: expect.stringContaining(
        "Android eval compiles against android.jar and Kotlin stdlib 2.0 only",
      ),
    });
    expect(androidxErr.message).toContain("check.kt:3:");

    const plainErr = await compileKotlin(
      'import android.os.Build\n\nnoSuchMethod("Snippet.kt:3:17: error:")',
      new AbortController().signal,
    ).catch((e: unknown) => e);
    expect(plainErr).toBeInstanceOf(Error);
    if (!(plainErr instanceof Error)) throw new Error("Expected COMPILE_ERROR");
    expect(plainErr).toMatchObject({
      code: "COMPILE_ERROR",
      message: expect.stringContaining(
        "Snippet.kt:3:1: error: unresolved reference 'noSuchMethod'.",
      ),
    });
    expect(plainErr.message).toContain('noSuchMethod("Snippet.kt:3:17: error:")');
    expect(plainErr.message).not.toContain("android.jar");
  },
  60_000,
);

it.skipIf(!toolchain)(
  "verifies EvalScope reflection, inspection, overload disambiguation, and threading semantics on JVM",
  async () => {
    if (!toolchain) return;
    const dir = await mkdtemp(join(tmpdir(), "mobileuse-helpers-jvm-"));
    try {
      const stubs = join(dir, "AndroidStubs.kt");
      const helpers = join(dir, "EvalHelpers.kt");
      const harness = join(dir, "Harness.kt");
      const jar = join(dir, "harness.jar");

      await writeFile(
        stubs,
        `package android.app

open class Application {
    open val classLoader: ClassLoader get() = javaClass.classLoader
}
`,
      );
      const looperStub = join(dir, "LooperStubs.kt");
      await writeFile(
        looperStub,
        `package android.os

class Looper {
    companion object {
        private val main = Looper()
        private val current = ThreadLocal<Looper?>()
        @JvmStatic fun getMainLooper(): Looper = main
        @JvmStatic fun myLooper(): Looper? = current.get()
        @JvmStatic fun setCurrent(looper: Looper?) { current.set(looper) }
    }
}

class Handler(private val looper: Looper) {
    fun post(action: Runnable): Boolean {
        val thread = Thread({
            Looper.setCurrent(looper)
            try {
                action.run()
            } finally {
                Looper.setCurrent(null)
            }
        }, "fake-main-looper")
        thread.isDaemon = true
        thread.start()
        return true
    }
}
`,
      );
      const viewStub = join(dir, "ViewStub.kt");
      await writeFile(
        viewStub,
        `package android.view

open class View {
    private val mInternalFlags: Int = 123
    private val mPrivateFlags2: Int = 456
}
`,
      );
      await writeFile(helpers, evalHelpersSource);
      await writeFile(
        harness,
        `package ${snippetPackage}

import android.app.Application
import android.os.Looper
import java.io.Serializable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.coroutines.Continuation
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.intrinsics.COROUTINE_SUSPENDED
import kotlin.coroutines.intrinsics.suspendCoroutineUninterceptedOrReturn
import kotlin.coroutines.resume
import kotlin.coroutines.startCoroutine

open class BaseModel {
    private val parentSecret: String = "from-parent"
    private var writableField: Int = 10
    open fun baseCompute(x: Int, flag: Boolean): String = "base:$x:$flag"
}

class Leaf(val name: String, val child: Leaf? = null)

class PoisonToString(val tag: String) {
    var calls: Int = 0
    override fun toString(): String {
        calls++
        throw AssertionError("toString must never be invoked by inspect")
    }
}

class CycleNode(val label: String) {
    var next: CycleNode? = null
}

class CustomWidget(val businessTitle: String) : android.view.View()

class Subject : BaseModel() {
    val delegated: String by lazy { "delegated-ok" }
    var isVisible: Boolean = true
    var active: Boolean = false
    val nested: Leaf = Leaf("root", Leaf("mid", null))
    val poison: PoisonToString = PoisonToString("safe")
    var checkedCount: Int = 0
        set(value) {
            setterCalls++
            field = value
        }
    var setterCalls: Int = 0

    internal val internalProp: String = "internal-val"
    internal fun internalPing(code: Int): String = "pong:$code"

    fun overload(x: Int): String = "int:$x"
    fun overload(x: Long): String = "long:$x"
    fun ambiguous(x: CharSequence): String = "cs:$x"
    fun ambiguous(x: Serializable): String = "ser:$x"
    fun nullAmbiguous(x: String?): String = "str:$x"
    fun nullAmbiguous(x: Int?): String = "int:$x"
    fun explode(): String {
        throw IllegalStateException("room-main-thread-forbidden")
    }

    suspend fun asyncEcho(prefix: String, count: Long): String {
        return suspendCoroutineUninterceptedOrReturn { cont ->
            val t = Thread {
                Thread.sleep(20)
                cont.resume("$prefix:$count")
            }
            t.isDaemon = true
            t.start()
            COROUTINE_SUSPENDED
        }
    }

    suspend fun asyncFail(): String {
        throw IllegalArgumentException("suspend-boom")
    }

    companion object {
        @JvmStatic
        fun staticSum(a: Int, b: Long): Long = a + b
    }
}

fun check(cond: Boolean, message: String) {
    if (!cond) throw AssertionError(message)
}

inline fun <reified T : Throwable> expectThrows(label: String, block: () -> Unit): T {
    try {
        block()
    } catch (t: Throwable) {
        if (t is T) return t
        throw AssertionError("$label: expected \${T::class.java.name}, got \${t.javaClass.name}: \${t.message}", t)
    }
    throw AssertionError("$label: expected \${T::class.java.name} but succeeded")
}

fun <T> runBlockingMinimal(block: suspend () -> T): T {
    val latch = CountDownLatch(1)
    var outcome: Result<T>? = null
    block.startCoroutine(object : Continuation<T> {
        override val context: CoroutineContext = EmptyCoroutineContext
        override fun resumeWith(result: Result<T>) {
            outcome = result
            latch.countDown()
        }
    })
    check(latch.await(5, TimeUnit.SECONDS), "coroutine timed out")
    return outcome!!.getOrThrow()
}

fun main() {
    val app = Application()
    val subject = Subject()
    val scope = EvalScope(app, subject)

    // 1. clazz
    check(scope.clazz(Subject::class.java.name) == Subject::class.java, "clazz failed")

    // 2. prop: delegated, boolean, parent private field, internal $, multi-segment, null mid-path, missing diagnostic
    check(scope.prop(subject, "delegated") == "delegated-ok", "delegated getter failed")
    check(scope.prop(subject, "isVisible") == true, "isVisible getter failed")
    check(scope.prop(subject, "active") == false, "active boolean getter failed")
    check(scope.prop(subject, "parentSecret") == "from-parent", "parent private field failed")
    check(scope.prop(subject, "internalProp") == "internal-val", "internal $ prop failed")
    check(scope.prop(subject, "nested.child.name") == "mid", "multi-segment prop failed")

    val npe = expectThrows<NullPointerException>("mid null") {
        scope.prop(subject, "nested.child.child.name")
    }
    check(npe.message!!.contains("nested.child.child"), "NPE missing prefix: \${npe.message}")

    val missing = expectThrows<NoSuchFieldException>("missing prop") {
        scope.prop(subject, "nonExistentField")
    }
    check(missing.message!!.contains("Available:"), "Missing prop should list candidates: \${missing.message}")

    // 3. setProp: setter priority, boolean isXxx setter, field fallback, mismatched setter must NOT bypass
    scope.setProp(subject, "checkedCount", 7)
    check(subject.checkedCount == 7 && subject.setterCalls == 1, "setter priority failed")
    scope.setProp(subject, "isVisible", false)
    check(!subject.isVisible, "isVisible setter failed")
    scope.setProp(subject, "writableField", 99)
    check(scope.prop(subject, "writableField") == 99, "parent field write fallback failed")

    val badSetter = expectThrows<NoSuchMethodException>("setter type mismatch") {
        scope.setProp(subject, "checkedCount", "not-an-int")
    }
    check(subject.checkedCount == 7, "mismatched setter must not bypass to field")
    check(badSetter.message!!.contains("setCheckedCount(int)"), "setter error missing signature: \${badSetter.message}")

    // 4. call / callStatic / callSuspend: boxing, parent method, internal $, error candidates, Method disambiguation, exception unwrap
    check(scope.call(subject, "baseCompute", 5, true) == "base:5:true", "parent primitive boxing call failed")
    check(scope.call(subject, "overload", 12) == "int:12", "int overload failed")
    check(scope.call(subject, "overload", 12L) == "long:12", "long overload failed")
    check(scope.call(subject, "internalPing", 8) == "pong:8", "internal $ method call failed")
    check(scope.callStatic(Subject::class.java.name, "staticSum", 3, 4L) == 7L, "callStatic by name failed")

    val noMatch = expectThrows<NoSuchMethodException>("no matching overload") {
        scope.call(subject, "overload", "bad")
    }
    check(noMatch.message!!.contains("overload(int)") && noMatch.message!!.contains("overload(long)"), "missing candidate list: \${noMatch.message}")

    val ambig = expectThrows<IllegalArgumentException>("ambiguous interface overload") {
        scope.call(subject, "ambiguous", "hello")
    }
    check(ambig.message!!.contains("CharSequence") && ambig.message!!.contains("Serializable"), "ambiguous candidates missing: \${ambig.message}")

    val csMethod = Subject::class.java.getDeclaredMethod("ambiguous", CharSequence::class.java)
    check(scope.call(subject, csMethod, "hello") == "cs:hello", "explicit Method disambiguation failed")

    val nullAmbig = expectThrows<IllegalArgumentException>("null ambiguous overload") {
        scope.call(subject, "nullAmbiguous", null)
    }
    check(nullAmbig.message!!.contains("nullAmbiguous(String)") && nullAmbig.message!!.contains("nullAmbiguous(Integer)"), "null ambiguous candidates missing: \${nullAmbig.message}")

    val unwrapped = expectThrows<IllegalStateException>("call exception unwrap") {
        scope.call(subject, "explode")
    }
    check(unwrapped.message == "room-main-thread-forbidden", "exception unwrap message mismatch")

    // callSuspend
    val echoed = runBlockingMinimal { scope.callSuspend(subject, "asyncEcho", "hi", 200L) }
    check(echoed == "hi:200", "callSuspend failed: $echoed")
    val suspendErr = expectThrows<IllegalArgumentException>("callSuspend unwrap") {
        runBlockingMinimal { scope.callSuspend(subject, "asyncFail") }
    }
    check(suspendErr.message == "suspend-boom", "callSuspend error unwrap mismatch")

    // 5. inspect: does not call toString(), handles cycles
    val inspected = scope.inspect(subject, 2)
    check(subject.poison.calls == 0, "inspect must not call custom toString()")
    check(inspected["type"] == Subject::class.java.name, "inspect type mismatch")
    @Suppress("UNCHECKED_CAST")
    val fields = inspected["fields"] as Map<String, Any?>
    check(fields["parentSecret"] == "from-parent", "inspect should include parent fields")

    val cycA = CycleNode("A")
    val cycB = CycleNode("B")
    cycA.next = cycB
    cycB.next = cycA
    val cycInspected = scope.inspect(cycA, 4)
    @Suppress("UNCHECKED_CAST")
    val cycFields = cycInspected["fields"] as Map<String, Any?>
    @Suppress("UNCHECKED_CAST")
    val bFields = (cycFields["next"] as Map<String, Any?>)["fields"] as Map<String, Any?>
    check((bFields["next"] as String).startsWith("<cycle "), "cycle detection failed: \${bFields["next"]}")

    val widgetInspected = scope.inspect(CustomWidget("header"), 1)
    @Suppress("UNCHECKED_CAST")
    val widgetFields = widgetInspected["fields"] as Map<String, Any?>
    check(widgetFields["businessTitle"] == "header", "inspect should keep subclass fields")
    check(!widgetFields.containsKey("mInternalFlags"), "inspect should stop before android.view.View")

    // 6. methods
    val filtered = scope.methods(subject, "overload")
    check(filtered.any { it.contains("overload(int): String") } && filtered.any { it.contains("overload(long): String") }, "methods filter failed: $filtered")

    // 7. onMain / onWorker
    Looper.setCurrent(Looper.getMainLooper())
    val sameMain = runBlockingMinimal { scope.onMain { Looper.myLooper() === Looper.getMainLooper() } }
    check(sameMain, "onMain from main should run synchronously without deadlock")

    val ranOffMain = runBlockingMinimal {
        scope.onWorker { Looper.myLooper() !== Looper.getMainLooper() && Thread.currentThread().name == "mobileuse-eval-worker" }
    }
    check(ranOffMain, "onWorker from main should run on worker thread")
    repeat(3) { i ->
        val value = runBlockingMinimal { scope.onWorker { i * 2 } }
        check(value == i * 2, "repeated onWorker failed")
    }
    Thread.sleep(50)
    val leakedWorkers = Thread.getAllStackTraces().keys.count { it.name == "mobileuse-eval-worker" && it.isAlive }
    check(leakedWorkers == 0, "onWorker should not leak threads, found $leakedWorkers")

    val workerBoom = expectThrows<IllegalStateException>("onWorker exception propagation") {
        runBlockingMinimal { scope.onWorker { throw IllegalStateException("worker-fail") } }
    }
    check(workerBoom.message == "worker-fail", "onWorker exception message mismatch")

    Looper.setCurrent(null)
    val switchedToMain = runBlockingMinimal {
        scope.onMain { Looper.myLooper() === Looper.getMainLooper() }
    }
    check(switchedToMain, "onMain from worker should post to main looper")

    println("ALL_HELPERS_SEMANTICS_OK")
}
`,
      );

      const compile = await runJava([
        "-cp",
        toolchain.compiler,
        "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
        "-no-stdlib",
        "-no-reflect",
        "-language-version",
        "2.0",
        "-api-version",
        "2.0",
        "-jvm-target",
        "17",
        "-classpath",
        toolchain.stdlib,
        "-d",
        jar,
        stubs,
        looperStub,
        viewStub,
        helpers,
        harness,
      ]);
      expect(compile.status, compile.output).toBe(0);

      const exec = await runJava([
        "-cp",
        [jar, toolchain.stdlib].join(delimiter),
        `${snippetPackage}.HarnessKt`,
      ]);
      expect(exec.status, exec.output).toBe(0);
      expect(exec.output).toContain("ALL_HELPERS_SEMANTICS_OK");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  30_000,
);
