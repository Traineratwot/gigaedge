export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function runProcess(command: string, args: string[], timeoutMs = 10_000): Promise<ProcessResult> {
  const child = Bun.spawn([command, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, LC_ALL: "C" },
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearTimeout(timer);
  if (timedOut) {
    throw new Error(`Команда ${command} превысила лимит ${Math.round(timeoutMs / 1000)} с`);
  }
  return { stdout, stderr, exitCode };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
