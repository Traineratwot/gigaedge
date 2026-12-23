import { errorMessage } from "./process";

export async function downloadAudio24(mediaUrl: string): Promise<Buffer> {
  const url = new URL(mediaUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Media URL должен использовать HTTP или HTTPS");
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Media URL вернул HTTP ${response.status}`);
  const input = Buffer.from(await response.arrayBuffer());
  if (input.length > 50 * 1024 * 1024) throw new Error("Аудиофайл превышает 50 МБ");
  const child = Bun.spawn([
    "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
    "-f", "s16le", "-acodec", "pcm_s16le", "-ar", "24000", "-ac", "1", "pipe:1",
  ], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(input);
  await child.stdin.end();
  const [output, stderr, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`FFmpeg не смог преобразовать WAV/MP3: ${stderr.trim() || errorMessage(code)}`);
  return Buffer.from(output);
}
