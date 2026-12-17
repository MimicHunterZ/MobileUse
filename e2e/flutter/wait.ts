/** App discovery can succeed before Flutter has registered its snapshot channel. */
export async function captureFlutterTree(
  read: (timeoutMs: number) => { code: number; stdout: string },
): Promise<string> {
  const deadline = performance.now() + 25_000;
  for (;;) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new Error("Flutter snapshot channel not ready after 25s");
    const { code, stdout } = read(Math.min(10_000, remaining));
    if (code === 0) return stdout;
    const { error } = JSON.parse(stdout);
    if (error?.code !== "NOT_FOUND" || error.message !== "Flutter snapshot channel not ready") {
      throw new Error(`Unexpected tree error (${code}): ${stdout}`);
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(300, deadline - performance.now())),
    );
  }
}
