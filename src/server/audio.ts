import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AudioDevice, AudioDevicesResponse, AudioKind, AppConfig } from "../shared/types";
import { runProcess } from "./process";

export function parseAlsaDevices(output: string): AudioDevice[] {
  const devices: AudioDevice[] = [];
  for (const line of output.split("\n")) {
    const match = line.match(
      /^card\s+(\d+):\s+\S+\s+\[(.*?)\],\s+device\s+(\d+):\s+(.*?)\s+\[(.*?)\](?:\s+\[(.*?)\])?/,
    );
    if (!match) continue;
    const card = Number(match[1]);
    const device = Number(match[3]);
    devices.push({
      id: `hw:${card},${device}`,
      card,
      device,
      cardName: match[2]?.trim() ?? `Card ${card}`,
      deviceName: match[5]?.trim() ?? match[4]?.trim() ?? `Device ${device}`,
      description: match[6]?.trim() ?? "",
    });
  }
  return devices;
}

export class AudioService {
  private readonly asoundFile: string;

  constructor(private readonly dataDir: string) {
    this.asoundFile = join(dataDir, "asound.conf");
  }

  get configPath(): string {
    return this.asoundFile;
  }

  async listDevices(): Promise<AudioDevicesResponse> {
    try {
      const [playback, capture] = await Promise.all([
        runProcess("aplay", ["-l"]),
        runProcess("arecord", ["-l"]),
      ]);
      if (playback.exitCode !== 0 || capture.exitCode !== 0) {
        throw new Error((playback.stderr || capture.stderr).trim() || "ALSA не вернула список устройств");
      }
      return {
        available: true,
        playback: parseAlsaDevices(playback.stdout),
        capture: parseAlsaDevices(capture.stdout),
        error: null,
      };
    } catch (error) {
      return {
        available: false,
        playback: [],
        capture: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async writeConfig(config: AppConfig): Promise<void> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    const playback = config.playbackDevice || "hw:0,0";
    const capture = config.captureDevice || playback;
    const controlCard = playback.match(/^hw:(\d+),/)?.[1] ?? "0";
    const content = `pcm.!default {
    type asym
    playback.pcm { type plug slave.pcm "${playback}" }
    capture.pcm { type plug slave.pcm "${capture}" }
}
ctl.!default { type hw card ${controlCard} }
`;
    await writeFile(this.asoundFile, content, { mode: 0o600 });
  }

  async test(kind: AudioKind, device: string, playbackDevice: string): Promise<string> {
    if (kind === "playback") {
      const result = await runProcess("speaker-test", ["-D", device, "-c", "2", "-t", "wav", "-l", "1"], 15_000);
      if (result.exitCode !== 0) throw new Error(result.stderr.trim() || "Проверка динамика завершилась с ошибкой");
      return "Проверочный звук отправлен на динамик";
    }
    const recording = join(this.dataDir, "microphone-test.wav");
    try {
      const record = await runProcess(
        "arecord",
        ["-D", device, "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", "3", recording],
        10_000,
      );
      if (record.exitCode !== 0) throw new Error(record.stderr.trim() || "Не удалось записать микрофон");
      const play = await runProcess("aplay", ["-D", playbackDevice, recording], 10_000);
      if (play.exitCode !== 0) throw new Error(play.stderr.trim() || "Не удалось воспроизвести запись");
      return "Трёхсекундная запись воспроизведена через выбранный динамик";
    } finally {
      await unlink(recording).catch(() => undefined);
    }
  }
}
