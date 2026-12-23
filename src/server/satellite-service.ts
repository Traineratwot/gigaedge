import { randomUUID } from "node:crypto";
import type {
  SatelliteNode,
  SatelliteOverview,
  SatelliteSession,
  SatelliteSessionState,
  SatelliteSettings,
} from "../shared/types";
import { ConfigStore } from "./config";
import { HttpError } from "./http";
import { LogStore } from "./logs";
import { MediaEvent, SpotterProcess, WorkerPool } from "./media-worker";
import { SatelliteHub, SatelliteStreamState } from "./satellite-hub";
import { SatelliteRegistry } from "./satellite-registry";
import { SatelliteRtpStream } from "./satellite-rtp";

interface NodeRuntime {
  stream: SatelliteRtpStream;
  spotter: SpotterProcess;
  preRoll: Buffer[];
  preRollBytes: number;
  wakePending: boolean;
  remoteAddress: string;
}

interface SessionRuntime {
  value: SatelliteSession;
  workerId: string;
  playbackId: string | null;
  playbackPcm: Buffer;
  playbackSending: Promise<void>;
  settings: SatelliteSettings;
  timers: Set<ReturnType<typeof setTimeout>>;
}

interface ServiceOptions {
  adapterPath: string;
  modelDir: string;
  dataDir: string;
  rtpHost: string;
}

export class SatelliteService {
  readonly workers: WorkerPool;
  private readonly runtimes = new Map<string, NodeRuntime>();
  private readonly sessions = new Map<string, SessionRuntime>();
  private readonly recent: SatelliteSession[] = [];
  private readonly subscribers = new Set<() => void>();

  constructor(
    private readonly registry: SatelliteRegistry,
    private readonly hub: SatelliteHub,
    private readonly config: ConfigStore,
    private readonly logs: LogStore,
    options: ServiceOptions,
  ) {
    this.workers = new WorkerPool({
      adapterPath: options.adapterPath,
      modelDir: options.modelDir,
      dataDir: options.dataDir,
      mcpBaseUrl: `http://127.0.0.1:${process.env.GIGAEDGE_PORT ?? 8080}/api/satellite/mcp`,
      settings: () => this.config.get().satellite,
      logs,
      onEvent: (workerId, sessionId, event) => this.workerEvent(workerId, sessionId, event),
      onAudio: (_workerId, sessionId, pcm) => this.workerAudio(sessionId, pcm),
    });
    hub.onHello = (node, remoteAddress) => this.startNode(node, remoteAddress, options.rtpHost, options.adapterPath, options.modelDir);
    hub.onStreamState = (nodeId, state) => this.streamState(nodeId, state);
    hub.onPlaybackFinished = (nodeId, sessionId, playbackId) => this.playbackFinished(nodeId, sessionId, playbackId);
    hub.onDisconnect = (nodeId) => void this.stopNode(nodeId);
  }

  async start(): Promise<void> {
    await this.workers.start();
  }

  async overview(): Promise<SatelliteOverview> {
    return {
      nodes: this.registry.list(),
      sessions: [...[...this.sessions.values()].map((runtime) => runtime.value), ...this.recent].slice(0, 30),
      workers: await this.workers.list(),
    };
  }

  subscribe(callback: () => void): () => void {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  }

  configuration(nodeId: string): void {
    const node = this.registry.get(nodeId);
    this.hub.configuration(nodeId);
    void this.hub.command(nodeId, "microphone.set", { enabled: node.microphone }).catch(() => {});
    void this.hub.command(nodeId, "volume.set", { volume: node.volume }).catch(() => {});
    void this.hub.command(nodeId, "speaker_mute.set", { muted: node.speakerMute }).catch(() => {});
    this.emit();
  }

  remove(nodeId: string): void {
    this.hub.disconnect(nodeId);
    void this.stopNode(nodeId);
  }

  sessionCommand(sessionId: string): string {
    return this.findSession(sessionId)?.value.command ?? "";
  }

  nodeForSession(sessionId: string): string {
    return this.findSession(sessionId)?.value.nodeId ?? "";
  }

  async announce(nodeId: string, pcm24: Buffer): Promise<{ playbackId: string }> {
    const runtime = this.runtimes.get(nodeId);
    const node = this.registry.get(nodeId);
    if (!runtime || !node.online || !node.speaker) throw new HttpError(409, "Нода или динамик недоступны");
    if (this.activeForNode(nodeId)) throw new HttpError(409, "busy");
    const playbackId = randomUUID();
    this.hub.sendEvent(nodeId, "playback.start", { codec: runtime.stream.codec, sample_rate: 24000 }, { playbackId });
    await runtime.stream.play(pcm24);
    this.hub.sendEvent(nodeId, "playback.stop", {}, { playbackId });
    return { playbackId };
  }

  async stop(): Promise<void> {
    await Promise.all([...this.runtimes.keys()].map((nodeId) => this.stopNode(nodeId)));
    await this.workers.stop();
  }

  private async startNode(node: SatelliteNode, remoteAddress: string, rtpHost: string, adapterPath: string, modelDir: string): Promise<void> {
    await this.stopNode(node.nodeId);
    const stream = await SatelliteRtpStream.create(node.capabilities?.opus ? "opus" : "pcm16", this.logs);
    const runtime = {} as NodeRuntime;
    runtime.stream = stream;
    runtime.preRoll = [];
    runtime.preRollBytes = 0;
    runtime.wakePending = false;
    runtime.remoteAddress = remoteAddress;
    runtime.spotter = new SpotterProcess(
      adapterPath,
      modelDir,
      this.logs,
      node.nodeId,
      () => void this.wake(node.nodeId),
      () => this.emit(),
    );
    this.runtimes.set(node.nodeId, runtime);
    stream.receive((pcm) => this.microphoneAudio(node.nodeId, pcm));
    if (remoteAddress) stream.setPlaybackTarget(remoteAddress, 0);
    this.registry.setStream(node.nodeId, stream.state());
    await runtime.spotter.start();
    this.hub.sendEvent(node.nodeId, "stream.configure", {
      server_host: rtpHost,
      server_port: stream.capturePort,
      codec: stream.codec,
      direction: "sendrecv",
      capture: {
        sample_rate: 16000,
        channels: 1,
        payload_type: stream.capturePayloadType,
        ssrc: stream.captureSsrc,
        frame_ms: 20,
        rtp_clock_rate: 48000,
        rtcp_port: stream.capturePort + 1,
      },
      playback: {
        sample_rate: 24000,
        channels: 1,
        payload_type: stream.playbackPayloadType,
        ssrc: stream.playbackSsrc,
        frame_ms: 20,
        rtp_clock_rate: 48000,
        rtcp_port: stream.capturePort + 1,
      },
    });
    this.logs.add("info", "satellite", `${node.nodeId}: RTP ${stream.codec}, порт ${stream.capturePort}`);
    this.emit();
  }

  private microphoneAudio(nodeId: string, pcm: Buffer): void {
    const runtime = this.runtimes.get(nodeId);
    if (!runtime || !this.registry.get(nodeId).microphone) return;
    runtime.preRoll.push(Buffer.from(pcm));
    runtime.preRollBytes += pcm.length;
    while (runtime.preRollBytes > 32_000 && runtime.preRoll.length) {
      runtime.preRollBytes -= runtime.preRoll.shift()!.length;
    }
    runtime.spotter.audio(pcm);
    const active = this.activeForNode(nodeId);
    if (active && ["starting", "listening", "follow_up"].includes(active.value.state)) {
      this.workers.get(active.workerId)?.process.audio(pcm);
    }
  }

  private async wake(nodeId: string): Promise<void> {
    const runtime = this.runtimes.get(nodeId);
    if (!runtime || runtime.wakePending) return;
    const existing = this.activeForNode(nodeId);
    if (existing) {
      if (existing.value.state !== "speaking") this.hub.sound(nodeId, "busy", existing.value.sessionId);
      return;
    }
    const node = this.registry.get(nodeId);
    if (!node.roomId || !node.microphone) {
      this.hub.sound(nodeId, "busy");
      return;
    }
    runtime.wakePending = true;
    const sessionId = randomUUID();
    let workerId = "";
    try {
      const worker = await this.workers.acquire(sessionId, node.roomId);
      workerId = worker.id;
      const now = new Date().toISOString();
      const value: SatelliteSession = {
        sessionId,
        nodeId,
        roomId: node.roomId,
        workerId,
        state: "starting",
        command: null,
        answer: null,
        error: null,
        createdAt: now,
        updatedAt: now,
      };
      const session: SessionRuntime = {
        value,
        workerId,
        playbackId: null,
        playbackPcm: Buffer.alloc(0),
        playbackSending: Promise.resolve(),
        settings: { ...this.config.get().satellite },
        timers: new Set(),
      };
      this.sessions.set(sessionId, session);
      this.registry.setSession(nodeId, sessionId, "starting");
      this.hub.sound(nodeId, "wake", sessionId);
      this.hub.sendEvent(nodeId, "session.started", { room_id: node.roomId, worker_id: workerId }, { sessionId });
      for (const pcm of runtime.preRoll) worker.process.audio(pcm);
      worker.process.activate();
      this.timer(session, session.settings.speechStartTimeoutSeconds * 1000, "Таймаут начала речи");
      this.emit();
    } catch (error) {
      this.hub.sound(nodeId, "busy");
      if (workerId) this.workers.release(workerId, sessionId);
      this.logs.add("warn", "satellite", `${nodeId}: вызов отклонён: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      runtime.wakePending = false;
    }
  }

  private workerEvent(workerId: string, sessionId: string | null, event: MediaEvent): void {
    if (!sessionId) return;
    const session = this.sessions.get(sessionId);
    if (!session || session.workerId !== workerId) return;
    switch (event.type) {
      case "session.started":
        this.clearTimers(session);
        this.state(session, "listening");
        this.hub.sound(session.value.nodeId, "listen", sessionId);
        this.timer(session, session.settings.utteranceTimeoutSeconds * 1000, "Таймаут длительности фразы");
        break;
      case "command.final":
        this.clearTimers(session);
        session.value.command = event.text ?? "";
        this.state(session, "processing");
        this.hub.sound(session.value.nodeId, "listening_end", sessionId);
        this.timer(session, session.settings.commandTimeoutSeconds * 1000, "Таймаут обработки команды");
        break;
      case "answer":
        this.clearTimers(session);
        session.value.answer = event.text || null;
        if (!event.text) {
          this.close(sessionId, event.reason || "Пустой ответ ассистента", true);
          return;
        }
        session.playbackId = randomUUID();
        session.playbackPcm = Buffer.alloc(0);
        this.state(session, "speaking");
        this.hub.sendEvent(session.value.nodeId, "playback.start", {
          codec: this.runtimes.get(session.value.nodeId)?.stream.codec ?? "pcm16",
          sample_rate: 24000,
        }, { sessionId, playbackId: session.playbackId });
        this.timer(session, session.settings.playbackTimeoutSeconds * 1000, "Таймаут воспроизведения");
        break;
      case "tts.finished":
        session.playbackSending = session.playbackSending.then(async () => {
          const runtime = this.runtimes.get(session.value.nodeId);
          if (!runtime || !session.playbackId || !this.sessions.has(sessionId)) return;
          if (session.playbackPcm.length) {
            const padded = Buffer.concat([session.playbackPcm, Buffer.alloc((960 - session.playbackPcm.length % 960) % 960)]);
            session.playbackPcm = Buffer.alloc(0);
            await runtime.stream.play(padded);
          } else {
            await runtime.stream.play(Buffer.alloc(0));
          }
          this.hub.sendEvent(session.value.nodeId, "playback.stop", {}, { sessionId, playbackId: session.playbackId });
        });
        break;
      default:
        break;
    }
    this.emit();
  }

  private workerAudio(sessionId: string | null, pcm: Buffer): void {
    if (!sessionId) return;
    const session = this.sessions.get(sessionId);
    if (!session || session.value.state !== "speaking" || !session.playbackId) return;
    const runtime = this.runtimes.get(session.value.nodeId);
    if (!runtime) return;
    session.playbackPcm = Buffer.concat([session.playbackPcm, pcm]);
    const size = Math.floor(session.playbackPcm.length / 960) * 960;
    if (!size) return;
    const ready = Buffer.from(session.playbackPcm.subarray(0, size));
    session.playbackPcm = session.playbackPcm.subarray(size);
    session.playbackSending = session.playbackSending.then(() => runtime.stream.play(ready));
  }

  private playbackFinished(nodeId: string, sessionId: string, playbackId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.value.nodeId !== nodeId || session.playbackId !== playbackId || session.value.state !== "speaking") return;
    this.clearTimers(session);
    const timeout = session.settings.followUpTimeoutSeconds;
    if (!timeout) {
      this.close(sessionId, null);
      return;
    }
    this.state(session, "follow_up");
    this.workers.get(session.workerId)?.process.flushAudio();
    this.workers.get(session.workerId)?.process.activate();
    this.timer(session, timeout * 1000, "Окно продолжения диалога закрыто");
  }

  private streamState(nodeId: string, state: SatelliteStreamState): void {
    const runtime = this.runtimes.get(nodeId);
    if (!runtime) return;
    const host = state.playbackHost === "0.0.0.0" ? runtime.remoteAddress : state.playbackHost;
    if (!host) throw new Error("Не удалось определить адрес RTP ноды");
    runtime.stream.setPlaybackTarget(host, state.playbackPort);
    this.registry.setStream(nodeId, runtime.stream.state());
    this.emit();
  }

  private state(session: SessionRuntime, state: Exclude<SatelliteSessionState, "closed" | "error">): void {
    session.value.state = state;
    session.value.updatedAt = new Date().toISOString();
    const nodeState = state === "follow_up" ? "listening" : state;
    this.registry.setSession(session.value.nodeId, session.value.sessionId, nodeState);
    this.hub.sendEvent(session.value.nodeId, "session.state", { state }, { sessionId: session.value.sessionId });
    this.emit();
  }

  private close(sessionId: string, error: string | null, failed = false): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    this.clearTimers(session);
    this.workers.get(session.workerId)?.process.cancel();
    this.workers.release(session.workerId, sessionId);
    session.value.state = failed ? "error" : "closed";
    session.value.error = error;
    session.value.updatedAt = new Date().toISOString();
    this.recent.unshift(session.value);
    if (this.recent.length > 30) this.recent.pop();
    this.registry.setSession(session.value.nodeId, null, "idle");
    this.hub.sendEvent(session.value.nodeId, "session.stop", { reason: error }, { sessionId });
    if (error) this.hub.sound(session.value.nodeId, "listening_end", sessionId);
    this.logs.add(failed ? "warn" : "info", "satellite", `${session.value.nodeId}: сессия ${sessionId} завершена${error ? `: ${error}` : ""}`);
    this.emit();
  }

  private async stopNode(nodeId: string): Promise<void> {
    const active = this.activeForNode(nodeId);
    if (active) this.close(active.value.sessionId, "Нода отключилась", true);
    const runtime = this.runtimes.get(nodeId);
    if (!runtime) return;
    this.runtimes.delete(nodeId);
    await runtime.spotter.stop();
    runtime.stream.close();
  }

  private activeForNode(nodeId: string): SessionRuntime | undefined {
    return [...this.sessions.values()].find((session) => session.value.nodeId === nodeId);
  }

  private findSession(sessionId: string): SessionRuntime | undefined {
    return this.sessions.get(sessionId);
  }

  private timer(session: SessionRuntime, delay: number, reason: string): void {
    const timer = setTimeout(() => {
      session.timers.delete(timer);
      this.close(session.value.sessionId, reason, true);
    }, delay);
    session.timers.add(timer);
  }

  private clearTimers(session: SessionRuntime): void {
    for (const timer of session.timers) clearTimeout(timer);
    session.timers.clear();
  }

  private emit(): void {
    for (const callback of this.subscribers) callback();
  }
}
