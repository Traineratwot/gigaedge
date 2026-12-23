import { dlopen } from "bun:ffi";
import { randomInt } from "node:crypto";
import dgram from "node:dgram";
import type { SatelliteCodec, SatelliteStream } from "../shared/types";
import { LogStore } from "./logs";

const opus = dlopen("libopus.so.0", {
  opus_decoder_create: { args: ["i32", "i32", "ptr"], returns: "ptr" },
  opus_decode: { args: ["ptr", "ptr", "i32", "ptr", "i32", "i32"], returns: "i32" },
  opus_decoder_destroy: { args: ["ptr"], returns: "void" },
  opus_encoder_create: { args: ["i32", "i32", "i32", "ptr"], returns: "ptr" },
  opus_encoder_ctl: { args: ["ptr", "i32", "i32"], returns: "i32" },
  opus_encode: { args: ["ptr", "ptr", "i32", "ptr", "i32"], returns: "i32" },
  opus_encoder_destroy: { args: ["ptr"], returns: "void" },
});

class OpusDecoder {
  private readonly state: ReturnType<typeof opus.symbols.opus_decoder_create>;
  private readonly pcm = new Int16Array(320);

  constructor() {
    const error = new Int32Array(1);
    this.state = opus.symbols.opus_decoder_create(16000, 1, error);
    if (!this.state || error[0] !== 0) throw new Error(`Opus decoder error ${error[0]}`);
  }

  decode(packet: Buffer | null): Buffer {
    const samples = opus.symbols.opus_decode(this.state, packet, packet?.length ?? 0, this.pcm, 320, 0);
    if (samples < 0) return Buffer.alloc(640);
    return Buffer.from(this.pcm.buffer, this.pcm.byteOffset, samples * 2);
  }

  close(): void {
    opus.symbols.opus_decoder_destroy(this.state);
  }
}

class OpusEncoder {
  private readonly state: ReturnType<typeof opus.symbols.opus_encoder_create>;
  private readonly output = new Uint8Array(512);

  constructor() {
    const error = new Int32Array(1);
    this.state = opus.symbols.opus_encoder_create(24000, 1, 2049, error);
    if (!this.state || error[0] !== 0) throw new Error(`Opus encoder error ${error[0]}`);
    opus.symbols.opus_encoder_ctl(this.state, 4002, 24000);
    opus.symbols.opus_encoder_ctl(this.state, 4006, 1);
    opus.symbols.opus_encoder_ctl(this.state, 4012, 1);
    opus.symbols.opus_encoder_ctl(this.state, 4016, 0);
  }

  encode(pcm: Buffer): Buffer {
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
    const size = opus.symbols.opus_encode(this.state, samples, 480, this.output, this.output.length);
    if (size < 0) throw new Error(`Opus encoding error ${size}`);
    return Buffer.from(this.output.buffer, this.output.byteOffset, size);
  }

  close(): void {
    opus.symbols.opus_encoder_destroy(this.state);
  }
}

interface QueuedPacket {
  sequence: number;
  timestamp: number;
  payload: Buffer;
}

export class SatelliteRtpStream {
  readonly capturePayloadType: number;
  readonly captureSsrc: number;
  readonly playbackPayloadType: number;
  readonly playbackSsrc: number;
  readonly codec: SatelliteCodec;
  readonly capturePort: number;

  private readonly socket: dgram.Socket;
  private readonly rtcp: dgram.Socket;
  private readonly decoder: OpusDecoder | null;
  private readonly encoder: OpusEncoder | null;
  private readonly packets = new Map<number, QueuedPacket>();
  private expectedSequence: number | null = null;
  private playbackHost = "";
  private playbackPort = 0;
  private playbackSequence = randomInt(0, 0xffff);
  private playbackTimestamp = randomInt(0, 0xffffffff);
  private playbackPackets = 0;
  private playbackOctets = 0;
  private receivedPackets = 0;
  private lostPackets = 0;
  private closed = false;
  private sending: Promise<void> = Promise.resolve();
  private rtcpTimer: ReturnType<typeof setInterval> | null = null;

  private constructor(codec: SatelliteCodec, socket: dgram.Socket, rtcp: dgram.Socket, private readonly logs: LogStore) {
    this.codec = codec;
    this.socket = socket;
    this.rtcp = rtcp;
    this.capturePort = socket.address().port;
    this.capturePayloadType = codec === "opus" ? 97 : 96;
    this.playbackPayloadType = codec === "opus" ? 99 : 98;
    this.captureSsrc = randomInt(1, 0xffffffff);
    this.playbackSsrc = randomInt(1, 0xffffffff);
    this.decoder = codec === "opus" ? new OpusDecoder() : null;
    this.encoder = codec === "opus" ? new OpusEncoder() : null;
  }

  static async create(codec: SatelliteCodec, logs: LogStore): Promise<SatelliteRtpStream> {
    const portMin = Number(process.env.GIGAEDGE_RTP_PORT_MIN ?? 40000);
    const portMax = Number(process.env.GIGAEDGE_RTP_PORT_MAX ?? 40098);
    const portCount = Math.max(1, Math.floor((portMax - portMin) / 2) + 1);
    const first = randomInt(0, portCount);
    for (let attempt = 0; attempt < portCount; attempt++) {
      const port = portMin + ((first + attempt) % portCount) * 2;
      const socket = dgram.createSocket("udp4");
      const rtcp = dgram.createSocket("udp4");
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once("error", reject);
          socket.bind(port, "0.0.0.0", () => {
            socket.off("error", reject);
            const rtpPort = socket.address().port;
            rtcp.once("error", reject);
            rtcp.bind(rtpPort + 1, "0.0.0.0", () => {
              rtcp.off("error", reject);
              resolve();
            });
          });
        });
        return new SatelliteRtpStream(codec, socket, rtcp, logs);
      } catch {
        try { socket.close(); } catch {}
        try { rtcp.close(); } catch {}
      }
    }
    throw new Error("Не удалось выделить RTP/RTCP-порты");
  }

  receive(onAudio: (pcm: Buffer) => void): void {
    this.socket.on("message", (raw) => {
      const packet = this.parse(raw);
      if (!packet) return;
      if (this.expectedSequence === null) this.expectedSequence = packet.sequence;
      const relative = ((packet.sequence - this.expectedSequence + 0x8000) & 0xffff) - 0x8000;
      if (relative < 0 || this.packets.has(packet.sequence)) return;
      this.packets.set(packet.sequence, packet);
      this.receivedPackets++;
      this.drain(onAudio);
    });
    this.rtcp.on("message", () => {});
    this.rtcpTimer = setInterval(() => this.sendRtcp(), 5_000);
    this.rtcpTimer.unref();
  }

  setPlaybackTarget(host: string, port: number): void {
    this.playbackHost = host;
    this.playbackPort = port;
  }

  state(): SatelliteStream {
    return {
      codec: this.codec,
      capturePort: this.capturePort,
      capturePayloadType: this.capturePayloadType,
      captureSsrc: this.captureSsrc,
      playbackHost: this.playbackHost || null,
      playbackPort: this.playbackPort || null,
      playbackPayloadType: this.playbackPayloadType,
      playbackSsrc: this.playbackSsrc,
    };
  }

  play(pcm: Buffer): Promise<void> {
    this.sending = this.sending.then(async () => {
      if (this.closed || !this.playbackHost || !this.playbackPort) throw new Error("RTP playback не настроен");
      for (let offset = 0; offset + 960 <= pcm.length; offset += 960) {
        const chunk = pcm.subarray(offset, offset + 960);
        const payload = this.encoder ? this.encoder.encode(chunk) : chunk;
        const header = Buffer.alloc(12);
        header[0] = 0x80;
        header[1] = this.playbackPayloadType;
        header.writeUInt16BE(this.playbackSequence, 2);
        header.writeUInt32BE(this.playbackTimestamp >>> 0, 4);
        header.writeUInt32BE(this.playbackSsrc, 8);
        this.socket.send(Buffer.concat([header, payload]), this.playbackPort, this.playbackHost);
        this.playbackSequence = (this.playbackSequence + 1) & 0xffff;
        this.playbackTimestamp = (this.playbackTimestamp + 960) >>> 0;
        this.playbackPackets++;
        this.playbackOctets += payload.length;
        await Bun.sleep(20);
      }
    });
    return this.sending;
  }

  close(): void {
    if (this.closed) return;
    this.logs.add("info", "satellite", `RTP stream ${this.captureSsrc} закрыт`);
    this.closed = true;
    if (this.rtcpTimer) clearInterval(this.rtcpTimer);
    this.decoder?.close();
    this.encoder?.close();
    this.socket.close();
    this.rtcp.close();
  }

  private parse(raw: Buffer): QueuedPacket | null {
    if (raw.length < 13 || (raw[0]! >> 6) !== 2 || (raw[1]! & 0x7f) !== this.capturePayloadType || raw.readUInt32BE(8) !== this.captureSsrc) {
      return null;
    }
    const csrcCount = raw[0]! & 0x0f;
    let offset = 12 + csrcCount * 4;
    if (raw[0]! & 0x10) {
      if (raw.length < offset + 4) return null;
      offset += 4 + raw.readUInt16BE(offset + 2) * 4;
    }
    if (offset >= raw.length) return null;
    return {
      sequence: raw.readUInt16BE(2),
      timestamp: raw.readUInt32BE(4),
      payload: raw.subarray(offset),
    };
  }

  private drain(onAudio: (pcm: Buffer) => void): void {
    while (this.expectedSequence !== null) {
      let packet = this.packets.get(this.expectedSequence);
      if (!packet && this.packets.size <= 5) break;
      if (!packet) {
        this.lostPackets++;
        this.packets.set(this.expectedSequence, { sequence: this.expectedSequence, timestamp: 0, payload: Buffer.alloc(0) });
        packet = this.packets.get(this.expectedSequence)!;
      }
      this.packets.delete(this.expectedSequence);
      this.expectedSequence = (this.expectedSequence + 1) & 0xffff;
      const payload = packet.payload.length ? packet.payload : null;
      if (this.decoder) onAudio(this.decoder.decode(payload));
      else if (payload) onAudio(payload);
      else onAudio(Buffer.alloc(640));
    }
  }

  private sendRtcp(): void {
    if (!this.playbackHost || !this.playbackPort || this.closed) return;
    const packet = Buffer.alloc(52);
    packet[0] = 0x80;
    packet[1] = 200;
    packet.writeUInt16BE(6, 2);
    packet.writeUInt32BE(this.playbackSsrc, 4);
    const now = Date.now();
    const ntpSeconds = Math.floor(now / 1000) + 2_208_988_800;
    packet.writeUInt32BE(ntpSeconds, 8);
    packet.writeUInt32BE((now % 1000) * 4_294_967, 12);
    packet.writeUInt32BE(this.playbackTimestamp, 16);
    packet.writeUInt32BE(this.playbackPackets, 20);
    packet.writeUInt32BE(this.playbackOctets, 24);
    packet[28] = 0x81;
    packet[29] = 201;
    packet.writeUInt16BE(5, 30);
    packet.writeUInt32BE(this.playbackSsrc, 32);
    packet.writeUInt32BE(this.captureSsrc, 36);
    const total = this.receivedPackets + this.lostPackets;
    const fraction = total ? Math.min(255, Math.round(this.lostPackets / total * 256)) : 0;
    packet[40] = fraction;
    packet.writeUIntBE(Math.min(this.lostPackets, 0x7fffff), 41, 3);
    this.rtcp.send(packet, this.playbackPort + 1, this.playbackHost);
  }
}
