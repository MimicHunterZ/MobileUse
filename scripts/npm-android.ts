// Exercise the installed package, with real JDK/SDK probes. Only the seed may
// access the network. Repeat failures with the exact bytes from that install.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import fs, {
  copyFileSync,
  existsSync,
  lstatSync,
  type MakeDirectoryOptions,
  mkdirSync,
  mkdtempSync,
  type RmOptions,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { mock } from "node:test";
import { promisify } from "node:util";
import { type KotlinJar, kotlinJars } from "../packages/mobileuse-daemon/src/eval/kotlin-jars.ts";
import { installCli } from "./npm-install.ts";

const root = resolve(import.meta.dirname, "..");
const version = readFileSync(join(root, "VERSION"), "utf8").trim();
const tarball = resolve(
  process.argv[2] ?? join(root, "artifacts/npm", `mimichunterz-mobileuse-${version}.tgz`),
);
const cwd = mkdtempSync(join(tmpdir(), "mobileuse-setup-"));
const execute = promisify(execFile);
const args = ["setup", "android"];

try {
  const { pkg, bin } = installCli(cwd, tarball, version);
  const first = await execute(bin, args, {
    cwd,
    env: { ...process.env, MOBILEUSE_HOME: join(cwd, "seed") },
  });
  const seed = JSON.parse(first.stdout).data;
  assert.equal(seed.compilerVersion, "2.0.21");
  assert.equal(seed.snippetVersion, "2.0.0");
  assert.equal(kotlinJars.length, 9);
  const home = join(cwd, "isolated home");
  const dir = join(home, "toolchains/kotlin", seed.compilerVersion);
  const other = join(dirname(dir), "9.9.9");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "keep"), "keep");
  const cache = join(cwd, "external");
  const gradle = join(cache, "gradle");
  const kotlin = join(cache, "kotlinc");
  Object.assign(process.env, {
    HOME: cache,
    GRADLE_USER_HOME: gradle,
    KOTLIN_HOME: kotlin,
    MOBILEUSE_HOME: home,
    ANDROID_HOME: resolve(seed.android, "../../.."),
    // Child processes in the race and concurrent installs cannot inherit fetch mocks.
    NODE_OPTIONS: "--import=data:text/javascript,globalThis.fetch=undefined",
  });
  function checkInstall(damaged?: { path: string; bytes: Buffer }) {
    assert(!existsSync(join(home, "daemon.sock")));
    assert.deepEqual(readdirSync(dirname(dir)).sort(), ["2.0.21", "9.9.9"]);
    assert.equal(readFileSync(join(other, "keep"), "utf8"), "keep");
    for (const folder of [dir, join(dir, "lib"), join(dir, "snippet")])
      assert(lstatSync(folder).isDirectory(), folder);
    for (const jar of kotlinJars) {
      const path = join(dir, jar.path);
      assert(lstatSync(path).isFile(), path);
      const bytes = readFileSync(path);
      if (path === damaged?.path) assert.deepEqual(bytes, damaged.bytes);
      else assert.equal(hash("sha256", bytes), jar.sha256);
    }
  }

  const { runCli } = await import(join(pkg, "dist/index.mjs"));
  const missing = kotlinJars.find((jar) => jar.name === "kotlin-daemon-embeddable");
  assert(missing);
  const repair = urlFor(missing);
  const lock = `${dir}.lock`;
  const { lstat, mkdir, open, rename, rm, stat } = fs.promises;
  function failRead(path: string, reason: string, occurrence = 1) {
    let reads = 0;
    const { createReadStream } = fs;
    function* partial() {
      yield Buffer.of(0);
      throw new Error(reason);
    }
    mock.method(fs, "createReadStream", (...args: Parameters<typeof createReadStream>) => {
      if (args[0] === path && ++reads === occurrence) return Readable.from(partial());
      return createReadStream(...args);
    });
    return () => assert.equal(reads, occurrence);
  }

  function failCleanup(kind: "stage" | "backup") {
    let leftover = "";
    mock.method(fs.promises, "rmdir", async (path: string) => {
      assert.equal(path, lock);
      throw new Error("EACCES releasing lock");
    });
    mock.method(fs.promises, "rm", async (path: string, options?: RmOptions) => {
      if (!options?.recursive) return rm(path, options);
      leftover = path;
      throw new Error("EIO removing directory");
    });
    return (message: string) => {
      assert(message.includes(lock) && message.includes("EACCES releasing lock"), message);
      assert.match(message, /only if no setup is running/);
      assert(leftover.startsWith(`${dir}.setup-`));
      assert.equal(leftover.endsWith(".previous"), kind === "backup");
      assert(message.includes(`Cannot remove ${kind} ${leftover}`), message);
      assert.match(message, /EIO removing directory/);
      rmSync(lock, { recursive: true });
      rmSync(leftover, { recursive: true });
    };
  }

  function urlFor({ group, name, version, file }: KotlinJar) {
    return ["https://repo1.maven.org/maven2", ...group.split("."), name, version, file].join("/");
  }
  type Download = () => Response | Promise<Response>;
  type RequestStep = [string, Download];
  async function setup(
    options: {
      error?: RegExp;
      download?: Download;
      requests?: RequestStep[];
      cleanup?: "stage" | "backup";
    } = {},
  ) {
    const { error, download, requests = download ? [[repair, download]] : [], cleanup } = options;
    const checkCleanup = cleanup && failCleanup(cleanup);
    let index = 0;
    let previous: Response | undefined;
    const request: typeof fetch = async (url, options) => {
      assert(!previous || previous.bodyUsed);
      const step = requests[index++];
      assert(step && String(url) === step[0], `Unexpected download at request ${index}`);
      assert(options?.signal instanceof AbortSignal);
      assert.equal(options?.redirect, "manual");
      assert.equal(
        new Headers(options?.headers).get("user-agent"),
        `MobileUse/${version} (+https://github.com/MimicHunterZ/MobileUse)`,
      );
      previous = await step[1]();
      return previous;
    };
    const fetchJar = mock.method(globalThis, "fetch", request);
    // The bundle uses named imports of the built-ins. Scope each fault to one repair.
    syncBuiltinESMExports();
    try {
      const result = await runCli(args);
      assert.equal(fetchJar.mock.callCount(), requests.length, result.stdout);
      const body = JSON.parse(result.stdout);
      assert.equal(result.exitCode, error ? 2 : 0, result.stdout);
      assert.equal(body.ok, !error, result.stdout);
      assert.equal(result.stderr, undefined);
      if (error) {
        assert.equal(body.error.code, "COMPILE_ERROR");
        assert.match(body.error.message, error);
        assert.match(body.error.message, /mobileuse setup android/);
        checkCleanup?.(body.error.message);
      } else {
        assert.equal(body.data.path, dir);
        if (checkCleanup) {
          assert(Array.isArray(body.data.warnings));
          assert.equal(body.data.warnings.length, 2);
          checkCleanup(body.data.warnings.join(" "));
        } else assert(!("warnings" in body.data));
        checkInstall();
      }
      return body;
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
  }

  // A local Android Studio installation can still supply files even with an empty HOME.
  function isolateCache() {
    mock.method(fs.promises, "stat", async (path: string) => {
      if (path === seed.android || path === seed.d8 || path.startsWith(dir)) return stat(path);
      throw Object.assign(new Error("Empty cache"), { code: "ENOENT" });
    });
  }
  isolateCache();
  await setup({
    requests: kotlinJars.map((jar) => [
      urlFor(jar),
      () => new Response(readFileSync(join(seed.path, jar.path))),
    ]),
  });
  const compiler = kotlinJars.find((jar) => jar.name === "kotlin-compiler-embeddable");
  assert(compiler);
  const installedCompiler = join(dir, compiler.path);
  rmSync(installedCompiler);
  const central = urlFor(compiler);
  const release =
    "https://github.com/JetBrains/kotlin/releases/download/v2.0.21/kotlin-compiler-embeddable-2.0.21.jar";
  const asset =
    "https://release-assets.githubusercontent.com/github-production-release-asset/3432266/12345678-1234-1234-1234-123456789abc?sig=secret-token";
  function redirect(url: string, status: number, location: string): RequestStep {
    return [url, () => new Response("redirect", { status, headers: { location } })];
  }
  const toRelease = redirect(central, 301, release.replace("JetBrains", "jetbrains"));
  const toAsset = redirect(release, 302, asset);
  async function rejectDownload(error: RegExp, ...requests: RequestStep[]) {
    isolateCache();
    const result = await setup({ error, requests });
    assert.doesNotMatch(result.error.message, /secret-|12345678-1234/);
    assert(!existsSync(installedCompiler));
  }
  await rejectDownload(/HTTP 302/, redirect(central, 302, release));
  for (const target of [
    release.replace("v2.0.21", "v2.0.22"),
    `${release}.asc`,
    release.replace("github.com", "github.com.example"),
  ])
    await rejectDownload(/HTTP 301/, redirect(central, 301, target));
  for (const target of [
    asset.replace("3432266", "34322660"),
    asset.replace("//", "//secret-user@"),
    asset.replace("https:", "http:"),
  ])
    await rejectDownload(/HTTP 302/, toRelease, redirect(release, 302, target));
  await rejectDownload(/HTTP 302/, toRelease, toAsset, redirect(asset, 302, asset));
  const rejectAsset = (error: RegExp, body: Download) =>
    rejectDownload(error, toRelease, toAsset, [asset, body]);
  await rejectAsset(/GitHub release asset/, () => Promise.reject(new Error(asset)));
  mock.method(fs, "createWriteStream", () => {
    throw Object.assign(new Error("Cannot open stage"), { code: "EACCES" });
  });
  await rejectAsset(/EACCES/, () => new Response("x"));
  await rejectAsset(/SHA-256/, () => new Response(Buffer.alloc(compiler.size)));
  isolateCache();
  await setup({
    requests: [
      toRelease,
      toAsset,
      [asset, () => new Response(readFileSync(join(seed.path, compiler.path)))],
    ],
  });
  rmSync(dir, { recursive: true });

  const gradleCache = join(gradle, "caches/modules-2/files-2.1");
  const maven = join(cache, ".m2/repository");
  let local: string | undefined;
  let unreadable: string | undefined;
  for (const [i, jar] of kotlinJars.entries()) {
    const artifact = join(jar.name, jar.version);
    const gradleFile = join(gradleCache, jar.group, artifact, "hash", jar.file);
    const mavenFile = join(maven, ...jar.group.split("."), artifact, jar.file);
    const kotlinFile = join(kotlin, "lib", `${jar.name}.jar`);
    const path = [gradleFile, mavenFile, kotlinFile][i % 3];
    assert(path);
    mkdirSync(dirname(path), { recursive: true });
    const source = join(seed.path, jar.path);
    if (i === 1) {
      // Skip an unreadable Gradle entry and follow the valid Maven file link.
      mkdirSync(dirname(gradleFile), { recursive: true });
      copyFileSync(source, gradleFile);
      unreadable = gradleFile;
      symlinkSync(source, path);
    } else copyFileSync(source, path);
    if (jar === missing) local = path;
  }
  assert(local && unreadable);
  mock.method(fs, "createReadStream", () => {
    process.emit("SIGINT");
    throw new Error("Interrupted candidate read");
  });
  await setup({ error: /Setup interrupted/ });
  mock.method(fs.promises, "open", async (path: string, flags: string) => {
    const output = await open(path, flags);
    mock.method(output, "writeFile", async () => {
      throw new Error("ENOSPC writing stage");
    });
    return output;
  });
  await setup({ error: /ENOSPC writing stage/ });
  assert(!existsSync(dir));
  const checkSkipped = failRead(unreadable, "EIO reading Gradle cache");
  await setup();
  checkSkipped();
  const { ino } = statSync(dir);
  await setup();
  assert.equal(statSync(dir).ino, ino);
  // The same file name and length are insufficient. Failed publication must
  // retain the existing files and never expose the staging directory.
  const installed = join(dir, missing.path);
  const valid = readFileSync(join(seed.path, missing.path));
  const download = () => new Response(valid);
  const bad = Buffer.from(valid);
  bad[0] = 0;
  writeFileSync(local, bad);
  writeFileSync(installed, bad);
  function checkOriginal() {
    assert.equal(statSync(dir).ino, ino);
    checkInstall({ path: installed, bytes: bad });
  }
  for (const [location, error] of [
    [
      "https://secret-user:secret-pass@other.example/secret-path?secret-token=1#secret-fragment",
      /HTTP 302 \(Location origin https:\/\/other\.example\)/,
    ],
    ["https://[secret-invalid", /HTTP 302/],
  ] as const) {
    const response = new Response("redirect", { status: 302, headers: { location } });
    const result = await setup({ error, download: () => response });
    assert.doesNotMatch(result.error.message, /secret-/);
    assert(response.bodyUsed);
    checkOriginal();
  }
  const interrupted = new ReadableStream({
    start(stream) {
      stream.enqueue(new Uint8Array([1]));
    },
    pull(stream) {
      stream.error(new Error("Connection lost"));
    },
  });
  await setup({ error: /Connection lost/, download: () => new Response(interrupted) });
  checkOriginal();
  await setup({ error: /SHA-256/, download: () => new Response(Buffer.alloc(valid.length)) });
  checkOriginal();
  mock.method(fs, "createWriteStream", (path: string) => {
    const full = Object.assign(new Error("ENOSPC writing download"), {
      code: "ENOSPC",
      syscall: "write",
      path,
    });
    return new Writable({ write: (_chunk, _encoding, done) => done(full) });
  });
  const failure = await setup({ error: /ENOSPC writing download/, download });
  assert.doesNotMatch(failure.error.message, /connectivity|network/i);
  checkOriginal();

  // Exercise local disk and publication faults without downloading anything.
  writeFileSync(local, valid);
  // Pass initial verification, then fail while copying the same managed JAR.
  failRead(installed, "EIO reading managed cache", 2);
  await setup({ error: /EIO reading managed cache/ });
  checkOriginal();
  mock.method(fs.promises, "lstat", async (path: string) => {
    if (path.startsWith(`${dir}.setup-`) && path.endsWith(missing.path)) writeFileSync(path, bad);
    return lstat(path);
  });
  await setup({ error: /SHA-256/ });
  checkOriginal();
  mock.method(fs.promises, "lstat", async (path: string) => {
    if (existsSync(lock)) throw new Error("EIO during locked recheck");
    return lstat(path);
  });
  await setup({ error: /EIO during locked recheck/ });
  checkOriginal();

  let busy = true;
  mock.method(fs.promises, "mkdir", async (path: string, options: MakeDirectoryOptions) => {
    if (path === lock && busy) {
      busy = false;
      setImmediate(() => process.emit("SIGINT"));
      throw Object.assign(new Error("Lock held"), { code: "EEXIST" });
    }
    return mkdir(path, options);
  });
  await setup({ error: /Setup interrupted/ });
  checkOriginal();

  for (const failRollback of [false, true]) {
    let backup = "";
    mock.method(fs.promises, "rename", async (from: string, to: string) => {
      if (from === dir) backup = to;
      if (to === dir && from !== backup) throw new Error("ENOSPC during publication");
      if (from === backup && failRollback) throw new Error("EACCES during restore");
      await rename(from, to);
    });
    const { error } = await setup({ error: /ENOSPC during publication/, cleanup: "stage" });
    if (failRollback) {
      assert.match(error.message, /EACCES during restore/);
      assert(backup && error.message.includes(backup));
      assert(!existsSync(dir));
      renameSync(backup, dir);
    }
    checkOriginal();
  }
  writeFileSync(local, bad);
  await setup({ download, cleanup: "backup" });

  writeFileSync(installed, bad);
  let published: number | undefined;
  await setup({
    cleanup: "stage",
    download: async () => {
      // Another installer finishes while this one is still downloading.
      writeFileSync(local, valid);
      await execute(bin, args, { cwd });
      published = statSync(dir).ino;
      return download();
    },
  });
  assert.equal(statSync(dir).ino, published);
  rmSync(dir, { recursive: true });
  await Promise.all([1, 2, 3].map(() => execute(bin, args, { cwd })));
  checkInstall();
  rmSync(cache, { recursive: true });
  // Links inside the installation are copy sources only. Repair without any
  // other local candidates, then remove the targets and verify offline reuse.
  for (const part of [missing.path, "lib", "snippet", ""]) {
    const source = join(seed.path, part);
    const link = join(dir, part);
    const original = statSync(source);
    rmSync(link, { recursive: true });
    symlinkSync(source, link, original.isDirectory() ? "dir" : "file");
    await setup();
    assert.equal(statSync(source).ino, original.ino);
  }
  rmSync(seed.path, { recursive: true });
  await setup();
  const { PATH } = process.env;
  Object.assign(process.env, { PATH: cwd });
  await setup({ error: /java on PATH/ });
  Object.assign(process.env, { PATH, ANDROID_HOME: join(cwd, "no-sdk") });
  await setup({ error: /ANDROID_HOME/ });
  checkInstall();
  console.log(
    "Verified packaged Android setup, cache reuse, cancellation, repair, rollback, concurrent publication and offline reuse",
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
