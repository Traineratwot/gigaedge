import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseDocument } from "yaml";
import type { SatelliteSettings, SatelliteWorker } from "../shared/types";
import { LogStore } from "./logs";

export type MediaEvent = {
  type: "ready" | "session.started" | "command.final" | "answer" | "tts.started" | "tts.finished" | "reset" | "pong";
  text?: string;
  reason?: string;
  listenAgain?: boolean;
  manual?: boolean;
  sampleRate?: number;
};

type Child = Bun.Subprocess<"pipe", "pipe", "pipe">;

interface MediaProcessOptions {
  adapterPath: string;
  modelDir: string;
  mcpUrl?: string;
  token?: string;
  spotterOnly?: boolean;
  logs: LogStore;
  label: string;
  onEvent: (event: MediaEvent) => void;
  onAudio: (pcm: Buffer) => void;
  onExit: (code: number, intentional: boolean) => void;
}

export class MediaProcess {
  readonly token = randomBytes(32).toString("base64url");
  private child: Child | null = null;
  private readyPromise: Promise<void> | null = null;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private input = Buffer.alloc(0);
  private stopping = false;

  constructor(private readonly options: MediaProcessOptions) {}

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  start(): Promise<void> {
    if (this.child) return this.readyPromise ?? Promise.resolve();
    this.stopping = false;
    this.input = Buffer.alloc(0);
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    const args = this.options.spotterOnly
      ? [this.options.adapterPath, "--spotter-only", this.options.modelDir]
      : [this.options.adapterPath, "--ha-url", this.options.mcpUrl ?? "", this.options.modelDir];
    const child = Bun.spawn(args, {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        GIGA_EDGE_HA_TOKEN: this.options.token ?? this.token,
        NO_PROXY: [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(","),
        LC_ALL: "C.UTF-8",
      },
    });
    this.child = child;
    void this.consumeStdout(child);
    void this.consumeStderr(child);
    void child.exited.then((code) => {
      if (this.child !== child) return;
      this.child = null;
      this.rejectReady?.(new Error(`Media-процесс завершился с кодом ${code}`));
      this.options.onExit(code, this.stopping);
    });
    return this.readyPromise;
  }

  audio(pcm: Buffer): void {
    this.frame(1, pcm);
  }

  text(text: string): void {
    this.frame(2, Buffer.from(text));
  }

  reset(): void {
    this.frame(3);
  }

  cancel(): void {
    this.frame(4);
  }

  activate(): void {
    this.frame(5);
  }

  flushAudio(): void {
    this.frame(9);
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    this.frame(7);
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 8_000);
    await child.exited;
    clearTimeout(timer);
  }

  private frame(kind: number, payload: Buffer = Buffer.alloc(0)): void {
    if (!this.child || this.stopping && kind !== 7) return;
    const header = Buffer.alloc(5);
    header[0] = kind;
    header.writeUInt32BE(payload.length, 1);
    this.child.stdin.write(Buffer.concat([header, payload]));
  }

  private async consumeStdout(child: Child): Promise<void> {
    const reader = child.stdout.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        this.input = Buffer.concat([this.input, Buffer.from(value)]);
        while (this.input.length >= 5) {
          const kind = this.input[0]!;
          const size = this.input.readUInt32BE(1);
          if (size > 2 * 1024 * 1024) throw new Error("Слишком большой media frame");
          if (this.input.length < size + 5) break;
          const payload = this.input.subarray(5, size + 5);
          this.input = this.input.subarray(size + 5);
          if (kind === 2) this.options.onAudio(Buffer.from(payload));
          else if (kind === 1) {
            const event = JSON.parse(payload.toString("utf8")) as MediaEvent;
            if (event.type === "ready") {
              this.resolveReady?.();
              this.resolveReady = null;
              this.rejectReady = null;
            }
            this.options.onEvent(event);
          }
        }
      }
    } catch (error) {
      this.options.logs.add("error", "worker", `${this.options.label}: ${String(error)}`);
      child.kill("SIGKILL");
    }
  }

  private async consumeStderr(child: Child): Promise<void> {
    const reader = child.stderr.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) this.options.logs.add(/error|failed|exception/i.test(line) ? "error" : "info", "worker", `${this.options.label}: ${line}`);
      }
    }
  }
}

interface WorkerEntry {
  id: string;
  process: MediaProcess;
  state: SatelliteWorker["state"];
  sessionId: string | null;
  roomId: string;
  startedAt: string | null;
  lastUsed: number;
  memoryRssBytes: number;
  peakMemoryRssBytes: number;
}

interface WorkerPoolOptions {
  adapterPath: string;
  modelDir: string;
  dataDir: string;
  mcpBaseUrl: string;
  settings: () => SatelliteSettings;
  logs: LogStore;
  onEvent: (workerId: string, sessionId: string | null, event: MediaEvent) => void;
  onAudio: (workerId: string, sessionId: string | null, pcm: Buffer) => void;
}

export class WorkerPool {
  private readonly workers = new Map<string, WorkerEntry>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: WorkerPoolOptions) {}

  async start(): Promise<void> {
    for (let index = 0; index < this.options.settings().llmWorkersMin; index++) {
      const worker = await this.create("", null);
      await worker.process.start();
      worker.state = "idle";
    }
    this.idleTimer = setInterval(() => void this.reapIdle(), 5_000);
    this.idleTimer.unref();
  }

  async reconcile(): Promise<void> {
    const settings = this.options.settings();
    while (this.workers.size < settings.llmWorkersMin) {
      const worker = await this.create("", null);
      await worker.process.start();
      worker.state = "idle";
    }
    for (const worker of [...this.workers.values()].reverse()) {
      if (this.workers.size <= settings.llmWorkersMax) break;
      if (worker.state === "idle") {
        await worker.process.stop();
        this.workers.delete(worker.id);
      }
    }
  }

  async acquire(sessionId: string, roomId: string): Promise<WorkerEntry> {
    let worker = [...this.workers.values()].find((item) => item.state === "idle");
    if (!worker) {
      if (this.workers.size >= this.options.settings().llmWorkersMax) throw new Error("Все LLM workers заняты");
      if (!(await this.hasMemory())) throw new Error("Недостаточно памяти для дополнительного LLM worker");
      worker = await this.create(roomId, sessionId);
    } else {
      worker.sessionId = sessionId;
      worker.state = "loading";
      if (worker.roomId !== roomId) {
        await worker.process.stop();
        worker.process = this.makeProcess(worker);
        await this.prepareModel(worker.id, roomId);
        worker.roomId = roomId;
      } else {
        worker.process.reset();
      }
    }
    const timeout = this.options.settings().llmWorkerStartupTimeoutSeconds * 1000;
    await Promise.race([
      worker.process.start(),
      Bun.sleep(timeout).then(() => { throw new Error("Таймаут запуска LLM worker"); }),
    ]);
    worker.state = "busy";
    worker.startedAt = new Date().toISOString();
    this.options.logs.add("info", "worker", `${worker.id} назначен сессии ${sessionId}, комната ${roomId}`);
    return worker;
  }

  release(workerId: string, sessionId: string): void {
    const worker = this.workers.get(workerId);
    if (!worker || worker.sessionId !== sessionId) return;
    worker.process.reset();
    worker.process.cancel();
    worker.sessionId = null;
    worker.state = "idle";
    worker.lastUsed = Date.now();
    this.options.logs.add("info", "worker", `${worker.id} освобождён после сессии ${sessionId}; контекст сброшен`);
  }

  get(workerId: string): WorkerEntry | undefined {
    return this.workers.get(workerId);
  }

  session(workerId: string): { sessionId: string | null; roomId: string } | null {
    const worker = this.workers.get(workerId);
    if (!worker) return null;
    if (worker.state === "starting" || worker.state === "loading") return { sessionId: worker.sessionId, roomId: worker.roomId };
    if (worker.state === "busy" && worker.sessionId) return { sessionId: worker.sessionId, roomId: worker.roomId };
    return null;
  }

  mcpToken(workerId: string): string {
    return this.workers.get(workerId)?.process.token ?? "";
  }

  async list(): Promise<SatelliteWorker[]> {
    return Promise.all([...this.workers.values()].map(async (worker) => {
      await this.metrics(worker);
      return {
        workerId: worker.id,
        pid: worker.process.pid,
        state: worker.state,
        sessionId: worker.sessionId,
        roomId: worker.roomId,
        memoryRssBytes: worker.memoryRssBytes,
        peakMemoryRssBytes: worker.peakMemoryRssBytes,
        startedAt: worker.startedAt,
      };
    }));
  }

  async stop(): Promise<void> {
    if (this.idleTimer) clearInterval(this.idleTimer);
    await Promise.all([...this.workers.values()].map((worker) => worker.process.stop()));
    this.workers.clear();
  }

  private async create(roomId: string, sessionId: string | null): Promise<WorkerEntry> {
    const id = `worker-${randomUUID().slice(0, 8)}`;
    await this.prepareModel(id, roomId);
    const worker = {} as WorkerEntry;
    worker.id = id;
    worker.state = sessionId ? "loading" : "starting";
    worker.sessionId = sessionId;
    worker.roomId = roomId;
    worker.startedAt = null;
    worker.lastUsed = Date.now();
    worker.memoryRssBytes = 0;
    worker.peakMemoryRssBytes = 0;
    worker.process = this.makeProcess(worker);
    this.workers.set(id, worker);
    return worker;
  }

  private makeProcess(worker: WorkerEntry): MediaProcess {
    return new MediaProcess({
      adapterPath: this.options.adapterPath,
      modelDir: join(this.options.dataDir, "workers", worker.id, "model"),
      mcpUrl: `${this.options.mcpBaseUrl}/${worker.id}`,
      logs: this.options.logs,
      label: worker.id,
      onEvent: (event) => this.options.onEvent(worker.id, worker.sessionId, event),
      onAudio: (pcm) => this.options.onAudio(worker.id, worker.sessionId, pcm),
      onExit: (code, intentional) => {
        if (intentional) return;
        worker.state = "error";
        worker.peakMemoryRssBytes = Math.max(worker.peakMemoryRssBytes, worker.memoryRssBytes);
        if (worker.sessionId) this.options.onEvent(worker.id, worker.sessionId, { type: "answer", text: "", reason: `worker_exit_${code}` });
      },
    });
  }

  private async prepareModel(workerId: string, roomId: string): Promise<void> {
    const target = join(this.options.dataDir, "workers", workerId, "model");
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true, mode: 0o700 });
    const copyTree = async (source: string, destination: string): Promise<void> => {
      await mkdir(destination, { recursive: true, mode: 0o700 });
      for (const entry of await readdir(source, { withFileTypes: true })) {
        const from = join(source, entry.name);
        const to = join(destination, entry.name);
        if (entry.isDirectory()) await copyTree(from, to);
        else if (entry.name.endsWith(".yaml")) await cp(from, to, { force: true });
        else await symlink(from, to);
      }
    };
    await copyTree(this.options.modelDir, target);
    const haFile = join(target, "function_calling", "model", "config.yaml");
    const haDocument = parseDocument(await readFile(haFile, "utf8"));
    const root = haDocument.toJS() as Array<{ type?: unknown }> | { nodes?: Array<{ type?: unknown }> };
    const nodes = Array.isArray(root) ? root : root.nodes;
    const index = nodes?.findIndex((node) => node.type === "ha_catalog") ?? -1;
    if (index < 0) throw new Error("В function_calling не найден ha_catalog");
    haDocument.setIn([...Array.isArray(root) ? [index] : ["nodes", index], "params", "current_room"], roomId);
    await writeFile(haFile, haDocument.toString(), "utf8");
    const sessionFile = join(target, "offline_assistant", "model", "config.yaml");
    const sessionDocument = parseDocument(await readFile(sessionFile, "utf8"));
    const sessionRoot = sessionDocument.toJS() as { nodes?: Array<{ type?: string }> };
    const sessionIndex = sessionRoot.nodes?.findIndex((node) => node.type === "assistant_session") ?? -1;
    if (sessionIndex >= 0) {
      sessionDocument.setIn(["nodes", sessionIndex, "params", "reply_timeout"], this.options.settings().commandTimeoutSeconds * 20);
    }
    const audioIndex = sessionRoot.nodes?.findIndex((node) => node.type === "accumulate_buffer" && (node as { name?: string }).name === "audio_for_asr_first_chunk") ?? -1;
    if (audioIndex >= 0) sessionDocument.setIn(["nodes", audioIndex, "params", "drop"], false);
    await writeFile(sessionFile, sessionDocument.toString(), "utf8");
  }

  private async metrics(worker: WorkerEntry): Promise<void> {
    const pid = worker.process.pid;
    if (!pid) return;
    try {
      const status = await readFile(`/proc/${pid}/status`, "utf8");
      worker.memoryRssBytes = Number(status.match(/^VmRSS:\s+(\d+)\s+kB$/m)?.[1] ?? 0) * 1024;
      worker.peakMemoryRssBytes = Math.max(worker.peakMemoryRssBytes, worker.memoryRssBytes);
    } catch {}
  }

  private async hasMemory(): Promise<boolean> {
    const observed = Math.max(0, ...[...this.workers.values()].map((worker) => worker.peakMemoryRssBytes));
    const required = (observed || 750 * 1024 * 1024) * 1.25;
    try {
      const meminfo = await readFile("/proc/meminfo", "utf8");
      const hostAvailable = Number(meminfo.match(/^MemAvailable:\s+(\d+)\s+kB$/m)?.[1] ?? 0) * 1024;
      let available = hostAvailable;
      const [limitText, currentText] = await Promise.all([
        readFile("/sys/fs/cgroup/memory.max", "utf8").catch(() => "max"),
        readFile("/sys/fs/cgroup/memory.current", "utf8").catch(() => "0"),
      ]);
      if (limitText.trim() !== "max") {
        available = Math.min(available, Number(limitText) - Number(currentText));
      }
      return available >= required;
    } catch {
      return false;
    }
  }

  private async reapIdle(): Promise<void> {
    const settings = this.options.settings();
    if (this.workers.size <= settings.llmWorkersMin) return;
    const now = Date.now();
    for (const worker of [...this.workers.values()].reverse()) {
      if (this.workers.size <= settings.llmWorkersMin) break;
      if (worker.state === "idle" && now - worker.lastUsed >= settings.llmWorkerIdleTimeoutSeconds * 1000) {
        await worker.process.stop();
        this.workers.delete(worker.id);
      }
    }
  }
}

export class SpotterProcess extends MediaProcess {
  constructor(adapterPath: string, modelDir: string, logs: LogStore, nodeId: string, onWake: () => void, onExit: () => void) {
    super({
      adapterPath,
      modelDir,
      spotterOnly: true,
      logs,
      label: `spotter-${nodeId}`,
      onEvent: (event) => {
        if (event.type === "session.started" && !event.manual) onWake();
      },
      onAudio: () => {},
      onExit,
    });
  }
}
