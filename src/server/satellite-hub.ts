import { randomUUID } from "node:crypto";
import type { Server, ServerWebSocket } from "bun";
import type { SatelliteCapabilities, SatelliteMessage, SatelliteNode, SatelliteTelemetry } from "../shared/types";
import { SATELLITE_PROTOCOL_VERSION } from "../shared/types";
import { HttpError } from "./http";
import { LogStore } from "./logs";
import { SatelliteRegistry } from "./satellite-registry";

interface SocketData {
  nodeId: string;
  remoteAddress: string;
  hello: boolean;
  seen: string[];
}

interface PendingCommand {
  resolve: (message: SatelliteMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface SatelliteStreamState {
  playbackHost: string;
  playbackPort: number;
  codec?: "opus" | "pcm16";
}

export class SatelliteHub {
  onHello: ((node: SatelliteNode, remoteAddress: string) => Promise<void> | void) | null = null;
  onStreamState: ((nodeId: string, stream: SatelliteStreamState) => void) | null = null;
  onPlaybackFinished: ((nodeId: string, sessionId: string, playbackId: string) => void) | null = null;
  onDisconnect: ((nodeId: string) => void) | null = null;

  private readonly sockets = new Map<string, ServerWebSocket<SocketData>>();
  private readonly pending = new Map<string, PendingCommand>();
  constructor(private readonly registry: SatelliteRegistry, private readonly logs: LogStore) {}

  upgrade(request: Request, server: Server<SocketData>): Response | undefined {
    const url = new URL(request.url);
    const nodeId = url.searchParams.get("node_id") ?? "";
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    if (!this.registry.authorize(nodeId, token)) {
      return Response.json({ error: "Некорректные node_id или токен ноды" }, { status: 401 });
    }
    if (this.sockets.has(nodeId)) return Response.json({ error: "Нода уже подключена" }, { status: 409 });
    const remoteAddress = (server.requestIP(request)?.address ?? "").replace(/^::ffff:/, "");
    if (!server.upgrade(request, { data: { nodeId, remoteAddress, hello: false, seen: [] } })) {
      throw new HttpError(400, "Ожидалось WebSocket Upgrade");
    }
    return undefined;
  }

  readonly websocket = {
    open: (socket: ServerWebSocket<SocketData>) => {
      this.logs.add("info", "satellite", `WSS подключение: ${socket.data.nodeId}`);
    },
    message: (socket: ServerWebSocket<SocketData>, raw: string | Buffer) => {
      void this.message(socket, raw).catch((error: unknown) => {
        this.send(socket, "error", { code: "bad_message", message: error instanceof Error ? error.message : String(error) });
      });
    },
    close: (socket: ServerWebSocket<SocketData>) => {
      const { nodeId, hello } = socket.data;
      if (this.sockets.get(nodeId) === socket) this.sockets.delete(nodeId);
      for (const [id, pending] of this.pending) {
        if (id.startsWith(`${nodeId}:`)) {
          clearTimeout(pending.timer);
          pending.reject(new Error("Нода отключилась"));
          this.pending.delete(id);
        }
      }
      if (hello) {
        this.registry.disconnected(nodeId);
        this.onDisconnect?.(nodeId);
        this.logs.add("warn", "satellite", `Нода отключилась: ${nodeId}`);
      }
    },
  };

  configuration(nodeId: string): void {
    const socket = this.sockets.get(nodeId);
    if (!socket) return;
    const node = this.registry.get(nodeId);
    this.send(socket, "configuration.updated", {
      name: node.name,
      room_id: node.roomId,
      ha_area_id: node.haAreaId,
      microphone: node.microphone,
      speaker: node.speaker,
      volume: node.volume,
      speaker_mute: node.speakerMute,
      sound_effects_enabled: node.soundEffectsEnabled,
    });
  }

  sendEvent(nodeId: string, type: string, payload: Record<string, unknown> = {}, ids: { sessionId?: string; playbackId?: string } = {}): void {
    const socket = this.sockets.get(nodeId);
    if (!socket) return;
    this.send(socket, type, payload, ids);
  }

  async command(nodeId: string, type: string, payload: Record<string, unknown> = {}, ids: { sessionId?: string; playbackId?: string } = {}): Promise<SatelliteMessage> {
    const socket = this.sockets.get(nodeId);
    if (!socket) throw new HttpError(409, "Нода не подключена");
    const messageId = randomUUID();
    const key = `${nodeId}:${messageId}`;
    const result = new Promise<SatelliteMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`Таймаут подтверждения ${type}`));
      }, 8_000);
      this.pending.set(key, { resolve, reject, timer });
    });
    this.send(socket, type, payload, ids, messageId);
    return result;
  }

  sound(nodeId: string, sound: "wake" | "listen" | "listening_end" | "busy", sessionId?: string): void {
    const node = this.registry.get(nodeId);
    if (!node.soundEffectsEnabled || node.speakerMute) return;
    this.sendEvent(nodeId, "sound.play", { sound }, sessionId ? { sessionId } : {});
  }

  disconnect(nodeId: string): void {
    this.sockets.get(nodeId)?.close(1008, "Нода удалена или токен отозван");
  }

  private async message(socket: ServerWebSocket<SocketData>, raw: string | Buffer): Promise<void> {
    if (raw.length > 65_536) throw new Error("Сообщение превышает 64 КБ");
    const message = JSON.parse(raw.toString()) as SatelliteMessage;
    if (message.protocol_version !== SATELLITE_PROTOCOL_VERSION || message.node_id !== socket.data.nodeId ||
        typeof message.message_id !== "string" || typeof message.type !== "string") {
      throw new Error("Некорректный envelope протокола");
    }
    if (socket.data.seen.includes(message.message_id)) return;
    socket.data.seen.push(message.message_id);
    if (socket.data.seen.length > 256) socket.data.seen.shift();
    if (!socket.data.hello && message.type !== "hello") throw new Error("Первым сообщением должно быть hello");

    if (message.type === "hello") {
      const capabilities = message.capabilities as SatelliteCapabilities | undefined;
      if (!capabilities || !Array.isArray(capabilities.capture_sample_rates) || !capabilities.capture_sample_rates.includes(16000) ||
          !Array.isArray(capabilities.playback_sample_rates) || !capabilities.playback_sample_rates.includes(24000)) {
        throw new Error("Нода не поддерживает обязательный аудиопрофиль 16/24 кГц");
      }
      socket.data.hello = true;
      const node = this.registry.connected(socket.data.nodeId, capabilities, String(message.firmware ?? ""));
      this.send(socket, "configuration", {
        name: node.name,
        room_id: node.roomId,
        ha_area_id: node.haAreaId,
        microphone: node.microphone,
        speaker: node.speaker,
        volume: node.volume,
        speaker_mute: node.speakerMute,
        sound_effects_enabled: node.soundEffectsEnabled,
      }, {}, message.message_id);
      this.ack(socket, message, "hello");
      this.sockets.set(socket.data.nodeId, socket);
      await this.onHello?.(node, socket.data.remoteAddress);
      return;
    }

    switch (message.type) {
      case "ping":
        this.send(socket, "pong", { timestamp: Date.now() }, {}, message.message_id);
        break;
      case "command.result": {
        const correlation = String(message.correlation_id ?? "");
        const pending = this.pending.get(`${socket.data.nodeId}:${correlation}`);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(`${socket.data.nodeId}:${correlation}`);
          if (message.ok === false) pending.reject(new Error(String(message.error ?? "Команда ноды отклонена")));
          else pending.resolve(message);
        }
        break;
      }
      case "telemetry": {
        const telemetry: SatelliteTelemetry = { updatedAt: new Date().toISOString() };
        if (typeof message.rssi === "number") telemetry.rssi = message.rssi;
        if (typeof message.jitter_ms === "number") telemetry.jitterMs = message.jitter_ms;
        if (typeof message.rtt_ms === "number") telemetry.rttMs = message.rtt_ms;
        if (typeof message.packets_lost === "number") telemetry.packetsLost = message.packets_lost;
        if (typeof message.buffer_ms === "number") telemetry.bufferMs = message.buffer_ms;
        if (typeof message.cpu_percent === "number") telemetry.cpuPercent = message.cpu_percent;
        if (typeof message.memory_bytes === "number") telemetry.memoryBytes = message.memory_bytes;
        this.registry.setTelemetry(socket.data.nodeId, telemetry);
        break;
      }
      case "stream.state": {
        const playbackHost = String(message.playback_host ?? "");
        const playbackPort = Number(message.playback_port);
        if (!playbackHost || !Number.isInteger(playbackPort) || playbackPort < 1 || playbackPort > 65535) {
          throw new Error("stream.state требует playback_host и playback_port");
        }
        this.onStreamState?.(socket.data.nodeId, {
          playbackHost,
          playbackPort,
          codec: message.codec === "pcm16" ? "pcm16" : "opus",
        });
        this.ack(socket, message, "stream.state");
        break;
      }
      case "playback.finished":
        if (message.session_id && message.playback_id) {
          this.onPlaybackFinished?.(socket.data.nodeId, message.session_id, message.playback_id);
        }
        this.ack(socket, message, "playback.finished");
        break;
      case "error":
        this.logs.add("warn", "satellite", `${socket.data.nodeId}: ${String(message.message ?? message.code ?? "ошибка")}`);
        break;
      default:
        this.send(socket, "error", { code: "unknown_type", message: `Неизвестный тип ${message.type}` }, {}, message.message_id);
    }
  }

  private ack(socket: ServerWebSocket<SocketData>, request: SatelliteMessage, type: string): void {
    this.send(socket, "command.result", { correlation_id: request.message_id, ok: true, command: type });
  }

  private send(
    socket: ServerWebSocket<SocketData>,
    type: string,
    payload: Record<string, unknown>,
    ids: { sessionId?: string; playbackId?: string; correlationId?: string } = {},
    messageId: string = randomUUID(),
  ): void {
    const message: SatelliteMessage = {
      protocol_version: SATELLITE_PROTOCOL_VERSION,
      message_id: messageId,
      type,
      node_id: socket.data.nodeId,
      ...ids.sessionId ? { session_id: ids.sessionId } : {},
      ...ids.playbackId ? { playback_id: ids.playbackId } : {},
      ...payload,
    };
    socket.send(JSON.stringify(message));
  }
}
