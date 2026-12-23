import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { AssistantLifecycle, AssistantStatus, LogLevel, TextCommandResult } from "../shared/types";
import { AudioService } from "./audio";
import { ConfigStore } from "./config";
import { LogStore } from "./logs";

type Child = Bun.Subprocess<"pipe", "pipe", "pipe">;

interface AssistantOptions {
  demoPath: string;
  modelDir: string;
  standaloneMcpUrl: string;
  sdkMcpUrl: string;
  config: ConfigStore;
  audio: AudioService;
  logs: LogStore;
}

export class AssistantManager {
  private child: Child | null = null;
  private state: AssistantLifecycle = "stopped";
  private startedAt: number | null = null;
  private starts = 0;
  private restarts = 0;
  private exitCode: number | null = null;
  private lastError: string | null = null;
  private lastCommand: string | null = null;
  private lastAnswer: string | null = null;
  private haConnected = false;
  private modelLoaded = false;
  private readonly intentional = new WeakSet<Child>();
  private readonly standalone = new WeakSet<Child>();
  private lastCpuSample: { at: number; jiffies: number } | null = null;
  private cpuPercent = 0;

  constructor(private readonly options: AssistantOptions) {}

  get isActive(): boolean {
    return this.child !== null;
  }

  get currentCommand(): string {
    return this.lastCommand ?? "";
  }

  async start(): Promise<void> {
    if (this.child) return;
    const config = this.options.config.get();
    if (!this.options.config.configured()) {
      throw new Error("Сначала заполните Home Assistant, микрофон и динамик");
    }
    if (!existsSync(this.options.demoPath)) throw new Error("Бинарник offline_assistant_demo не найден");
    if (!existsSync(this.options.modelDir)) throw new Error("Каталог моделей GigaEdge не найден");

    this.options.logs.addSecret(config.token);
    await this.options.audio.writeConfig(config);
    await this.options.config.applyModelConfig(this.options.modelDir);
    const child = this.spawn(["--ha-url", this.options.sdkMcpUrl, this.options.modelDir], config.token);
    this.child = child;
    this.state = "starting";
    this.startedAt = Date.now();
    this.starts++;
    this.exitCode = null;
    this.lastError = null;
    this.haConnected = false;
    this.modelLoaded = false;
    this.lastCpuSample = null;
    this.options.logs.add("info", "server", `Запуск ассистента (PID ${child.pid})`);
    this.observe(child);
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) {
      this.state = "stopped";
      return;
    }
    this.intentional.add(child);
    this.state = "stopping";
    this.options.logs.add("info", "server", `Остановка ассистента (PID ${child.pid})`);
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 8_000);
    await child.exited;
    clearTimeout(timer);
  }

  async restart(): Promise<void> {
    this.restarts++;
    await this.stop();
    await this.start();
  }

  async runText(command: string): Promise<TextCommandResult> {
    if (this.child) throw new Error("Остановите голосового ассистента перед текстовой проверкой");
    const text = command.trim();
    if (!text || text.length > 500) throw new Error("Команда должна содержать от 1 до 500 символов");
    const config = this.options.config.get();
    const standalone = !config.token;
    if (!existsSync(this.options.demoPath)) throw new Error("Бинарник offline_assistant_demo не найден");
    if (!existsSync(this.options.modelDir)) throw new Error("Каталог моделей GigaEdge не найден");

    this.options.logs.addSecret(config.token);
    await this.options.config.applyModelConfig(this.options.modelDir);
    const mcpUrl = standalone ? this.options.standaloneMcpUrl : this.options.sdkMcpUrl;
    const child = this.spawn(
      ["--ha-url", mcpUrl, "--text", "--mute", this.options.modelDir],
      standalone ? "standalone" : config.token,
    );
    this.child = child;
    this.intentional.add(child);
    if (standalone) this.standalone.add(child);
    this.state = "starting";
    this.startedAt = Date.now();
    this.lastCommand = text;
    this.lastAnswer = null;
    this.lastError = null;
    this.lastCpuSample = null;
    this.observe(child);
    child.stdin.write(`${text}\n`);
    await child.stdin.end();
    const timeout = setTimeout(() => {
      this.options.logs.add("error", "server", "Текстовая проверка превысила лимит 90 с");
      child.kill("SIGKILL");
    }, 90_000);
    const exitCode = await child.exited;
    clearTimeout(timeout);
    if (exitCode !== 0 && !this.lastError) this.lastError = `Текстовая проверка завершилась с кодом ${exitCode}`;
    return { command: text, answer: this.lastAnswer, exitCode };
  }

  async status(): Promise<AssistantStatus> {
    const pid = this.child?.pid ?? null;
    const metrics = pid ? await this.readMetrics(pid) : { cpuPercent: 0, memoryRssBytes: 0 };
    return {
      state: this.state,
      pid,
      uptimeSeconds: this.startedAt ? Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000)) : 0,
      starts: this.starts,
      restarts: this.restarts,
      exitCode: this.exitCode,
      lastError: this.lastError,
      lastCommand: this.lastCommand,
      lastAnswer: this.lastAnswer,
      haConnected: this.haConnected,
      modelLoaded: this.modelLoaded,
      ...metrics,
      demoAvailable: existsSync(this.options.demoPath),
      modelsAvailable: existsSync(this.options.modelDir),
    };
  }

  private spawn(args: string[], token: string): Child {
    return Bun.spawn([this.options.demoPath, ...args], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        GIGA_EDGE_HA_TOKEN: token,
        ALSA_CONFIG_PATH: this.options.audio.configPath,
        NO_PROXY: [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(","),
        LC_ALL: "C.UTF-8",
      },
    });
  }

  private observe(child: Child): void {
    void this.consume(child, child.stdout, "stdout");
    void this.consume(child, child.stderr, "stderr");
    void child.exited.then((code) => {
      if (this.child !== child) return;
      this.child = null;
      this.exitCode = code;
      this.startedAt = null;
      this.modelLoaded = false;
      this.haConnected = false;
      this.cpuPercent = 0;
      if (this.intentional.has(child)) {
        this.state = "stopped";
      } else {
        this.state = "error";
        this.lastError = `Ассистент неожиданно завершился с кодом ${code}`;
        this.options.logs.add("error", "server", this.lastError);
      }
    });
  }

  private async consume(child: Child, stream: ReadableStream<Uint8Array>, source: "stdout" | "stderr"): Promise<void> {
    const decoder = new TextDecoder();
    let pending = "";
    try {
      const reader = stream.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) this.handleLine(child, source, line);
      }
      pending += decoder.decode();
      if (pending) this.handleLine(child, source, pending);
    } catch (error) {
      this.options.logs.add("warn", "server", `Не удалось прочитать ${source}: ${String(error)}`);
    }
  }

  private handleLine(child: Child, source: "stdout" | "stderr", rawLine: string): void {
    const line = rawLine.trimEnd();
    if (!line.trim()) return;
    const standaloneReady = this.standalone.has(child) && line.includes("model loaded, Home Assistant connected");
    const diagnosticLine = line.replace(/\berror\s*=\s*(?:''|"")(?=\s|$)/gi, "");
    let level: LogLevel = "info";
    if (/error|failed|exception|did not answer|no answer|no Home Assistant token/i.test(diagnosticLine)) level = "error";
    else if (/warn/i.test(diagnosticLine)) level = "warn";
    this.options.logs.add(level, source, standaloneReady ? "offline_assistant_demo: model loaded, standalone mode" : line);

    const request = line.match(/>> request:\s*(.*)/);
    if (request) this.lastCommand = request[1] ?? null;
    const answer = line.match(/>> answer:\s*(.*)/);
    if (answer) this.lastAnswer = answer[1] ?? null;
    if (line.includes("model loaded, Home Assistant connected")) {
      if (this.child === child) {
        this.state = "running";
        this.modelLoaded = true;
        this.haConnected = !this.standalone.has(child);
        this.options.logs.add(
          "info",
          "server",
          this.standalone.has(child) ? "Модель загружена в автономном режиме" : "Модель загружена, Home Assistant подключён",
        );
      }
    }
    if (level === "error" && this.child === child) this.lastError = line;
  }

  private async readMetrics(pid: number): Promise<{ cpuPercent: number; memoryRssBytes: number }> {
    try {
      const [stat, status] = await Promise.all([
        readFile(`/proc/${pid}/stat`, "utf8"),
        readFile(`/proc/${pid}/status`, "utf8"),
      ]);
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const jiffies = Number(fields[11] ?? 0) + Number(fields[12] ?? 0);
      const now = Date.now();
      if (this.lastCpuSample) {
        const elapsed = (now - this.lastCpuSample.at) / 1000;
        const delta = jiffies - this.lastCpuSample.jiffies;
        if (elapsed > 0 && delta >= 0) this.cpuPercent = Math.max(0, (delta / 100 / elapsed) * 100);
      }
      this.lastCpuSample = { at: now, jiffies };
      const rssKb = Number(status.match(/^VmRSS:\s+(\d+)\s+kB$/m)?.[1] ?? 0);
      return { cpuPercent: this.cpuPercent, memoryRssBytes: rssKb * 1024 };
    } catch {
      return { cpuPercent: 0, memoryRssBytes: 0 };
    }
  }
}
