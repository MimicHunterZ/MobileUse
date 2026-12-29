import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, rm, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";

export const compilerVersion = "2.0.21";
export const snippetVersion = "2.0.0";

function jar(
  group: string,
  name: string,
  version: string,
  size: number,
  sha256: string,
  folder = "lib",
) {
  const file = `${name}-${version}.jar`;
  const mavenPath = `${group.replaceAll(".", "/")}/${name}/${version}/${file}`;
  return { group, name, version, size, sha256, file, mavenPath, path: join(folder, file) };
}

// Maven Central artifacts from kotlin-compiler-embeddable's runtime closure.
// Never put the compiler's own stdlib on the user snippet's classpath.
const kotlin = "org.jetbrains.kotlin";
const compiler = [
  jar(
    kotlin,
    "kotlin-compiler-embeddable",
    compilerVersion,
    58272093,
    "9fa8cdd1de0dccffe154c997d423ec6b5f53cd6d9177e3a77a9b0de03fb1bc81",
  ),
  jar(
    kotlin,
    "kotlin-stdlib",
    compilerVersion,
    1747660,
    "f31cc53f105a7e48c093683bbd5437561d1233920513774b470805641bedbc09",
  ),
  jar(
    kotlin,
    "kotlin-script-runtime",
    compilerVersion,
    43371,
    "9c111f8d08ade455566272d561921adc2b2cb6b7a4ccee38d9829c5e3a1ca6a3",
  ),
  jar(
    kotlin,
    "kotlin-daemon-embeddable",
    compilerVersion,
    345878,
    "b1a0a73c5022f8dd05a638c6b76b2bd7361818a1f3860ff2644133b1dd2bdb03",
  ),
  jar(
    kotlin,
    "kotlin-reflect",
    "1.6.10",
    3038560,
    "3277ac102ae17aad10a55abec75ff5696c8d109790396434b496e75087854203",
  ),
  jar(
    "org.jetbrains.intellij.deps",
    "trove4j",
    "1.0.20200330",
    572985,
    "c5fd725bffab51846bf3c77db1383c60aaaebfe1b7fe2f00d23fe1b7df0a439d",
  ),
  jar(
    "org.jetbrains.kotlinx",
    "kotlinx-coroutines-core-jvm",
    "1.6.4",
    1476653,
    "c24c8bb27bb320c4a93871501a7e5e0c61607638907b197aef675513d4c820be",
  ),
  jar(
    "org.jetbrains",
    "annotations",
    "13.0",
    17536,
    "ace2a10dc8e2d5fd34925ecac03e4988b2c0f851650c94b8cef49ba1bd111478",
  ),
];
const snippet = jar(
  kotlin,
  "kotlin-stdlib",
  snippetVersion,
  1729731,
  "240938c4aab8e73e888703e3e7d3f87383ffe5bd536d6d5e3c100d4cd0379fcf",
  "snippet",
);

export type KotlinJar = ReturnType<typeof jar>;
export const kotlinJars = [...compiler, snippet];

export function missingFile(error: unknown) {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

// A copy streams the same bytes into a new staging file and discards it on mismatch.
export async function verifyJar(
  path: string,
  jar: KotlinJar,
  signal?: AbortSignal,
  copy?: { destination: string; optional: boolean },
) {
  function readFailure(error: unknown) {
    signal?.throwIfAborted();
    // A transient read error does not establish that a cached JAR is damaged.
    if (!copy?.optional && !missingFile(error)) throw error;
  }
  // Only a copy source may be a link. Installed and staged JARs must stand alone.
  const file = await (copy ? stat : lstat)(path).catch(readFailure);
  if (!file?.isFile() || file.size !== jar.size) return false;

  let complete = false;
  async function* chunks() {
    try {
      yield* createReadStream(path, { signal, highWaterMark: 1024 * 1024, end: jar.size });
      complete = true;
    } catch (error) {
      readFailure(error);
    }
  }

  // Never treat a staging write error as an unreadable optional source.
  const hash = createHash("sha256");
  {
    await using output = copy && (await open(copy.destination, "wx"));
    for await (const chunk of chunks()) {
      hash.update(chunk);
      if (output) await output.writeFile(chunk);
    }
  }
  if (complete && hash.digest("hex") === jar.sha256) return true;
  if (copy) await rm(copy.destination);
  return false;
}

export async function verifiedKotlin(dir: string, signal?: AbortSignal) {
  // A regular file inside a linked directory still depends on the link target.
  for (const path of [dir, join(dir, "lib"), join(dir, "snippet")]) {
    signal?.throwIfAborted();
    const folder = await lstat(path).catch((error: unknown) => {
      if (!missingFile(error)) throw error;
    });
    if (!folder?.isDirectory()) return undefined;
  }
  for (const jar of kotlinJars) {
    signal?.throwIfAborted();
    if (!(await verifyJar(join(dir, jar.path), jar, signal))) return undefined;
  }
  return {
    compiler: compiler.map(({ path }) => join(dir, path)).join(delimiter),
    stdlib: join(dir, snippet.path),
  };
}
