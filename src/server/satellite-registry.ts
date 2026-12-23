import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  SatelliteCapabilities,
  SatelliteNode,
  SatelliteNodeUpdate,
  SatelliteTelemetry,
  SatelliteToken,
} from "../shared/types";
import { HttpError } from "./http";

interface StoredNode extends SatelliteNode {
  tokenHash: string;
  tokenRevoked: boolean;
}

interface RegistryFile {
  nodes: StoredNode[];
  integrationTokenHash: string;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function validId(value: string, label: string): string {
  const id = value.trim();
  if (!/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(id)) {
    throw new HttpError(400, `${label} должен содержать 3–64 символа: строчные латинские буквы, цифры и дефис`);
  }
  return id;
}

function publicNode(node: StoredNode): SatelliteNode {
  const { tokenHash: _tokenHash, tokenRevoked: _tokenRevoked, ...value } = node;
  return structuredClone(value);
}

export class SatelliteRegistry {
  private readonly file: string;
  private nodes = new Map<string, StoredNode>();
  private integrationTokenHash = "";

  constructor(dataDir: string) {
    this.file = join(dataDir, "satellites.json");
  }

  async init(): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.file, "utf8")) as Partial<RegistryFile>;
      for (const node of stored.nodes ?? []) {
        if (!node.nodeId || !node.tokenHash) continue;
        this.nodes.set(node.nodeId, {
          ...node,
          online: false,
          sessionId: null,
          stream: null,
          telemetry: null,
        });
      }
      this.integrationTokenHash = typeof stored.integrationTokenHash === "string" ? stored.integrationTokenHash : "";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await this.persist();
  }

  list(): SatelliteNode[] {
    return [...this.nodes.values()].map(publicNode);
  }

  get(nodeId: string): SatelliteNode {
    const node = this.nodes.get(nodeId);
    if (!node) throw new HttpError(404, "Нода не найдена");
    return publicNode(node);
  }

  async create(input: { nodeId: string; name: string; roomId?: string; haAreaId?: string }): Promise<SatelliteToken> {
    const nodeId = validId(input.nodeId, "Идентификатор ноды");
    if (this.nodes.has(nodeId)) throw new HttpError(409, "Нода с таким идентификатором уже существует");
    if (this.nodes.size >= 4) throw new HttpError(409, "Первая версия поддерживает не более четырёх нод");
    const now = new Date().toISOString();
    const token = randomBytes(32).toString("base64url");
    const node: StoredNode = {
      nodeId,
      name: this.name(input.name),
      roomId: input.roomId?.trim() ?? "",
      haAreaId: input.haAreaId?.trim() ?? "",
      microphone: true,
      speaker: true,
      soundEffectsEnabled: true,
      volume: 0.7,
      speakerMute: false,
      tokenHash: hashToken(token),
      tokenRevoked: false,
      createdAt: now,
      updatedAt: now,
      online: false,
      state: input.roomId?.trim() ? "offline" : "unassigned",
      firmware: "",
      capabilities: null,
      telemetry: null,
      stream: null,
      sessionId: null,
    };
    this.nodes.set(nodeId, node);
    await this.persist();
    return { node: publicNode(node), token };
  }

  async update(nodeId: string, update: SatelliteNodeUpdate): Promise<SatelliteNode> {
    const node = this.nodes.get(nodeId);
    if (!node) throw new HttpError(404, "Нода не найдена");
    if (update.name !== undefined) node.name = this.name(update.name);
    if (update.roomId !== undefined) {
      node.roomId = update.roomId.trim();
      if (node.roomId.length > 120) throw new HttpError(400, "Название комнаты слишком длинное");
    }
    if (update.haAreaId !== undefined) {
      node.haAreaId = update.haAreaId.trim();
      if (node.haAreaId.length > 120) throw new HttpError(400, "Area ID слишком длинный");
    }
    if (update.microphone !== undefined) node.microphone = update.microphone;
    if (update.speaker !== undefined) node.speaker = update.speaker;
    if (update.soundEffectsEnabled !== undefined) node.soundEffectsEnabled = update.soundEffectsEnabled;
    if (update.speakerMute !== undefined) node.speakerMute = update.speakerMute;
    if (update.volume !== undefined) {
      if (!Number.isFinite(update.volume) || update.volume < 0 || update.volume > 1) {
        throw new HttpError(400, "Громкость должна быть в диапазоне 0–1");
      }
      node.volume = update.volume;
    }
    if (!node.roomId) node.state = "unassigned";
    else if (node.state === "unassigned") node.state = node.online ? "idle" : "offline";
    node.updatedAt = new Date().toISOString();
    await this.persist();
    return publicNode(node);
  }

  async rotateToken(nodeId: string): Promise<SatelliteToken> {
    const node = this.nodes.get(nodeId);
    if (!node) throw new HttpError(404, "Нода не найдена");
    const token = randomBytes(32).toString("base64url");
    node.tokenHash = hashToken(token);
    node.tokenRevoked = false;
    node.online = false;
    node.state = node.roomId ? "offline" : "unassigned";
    node.updatedAt = new Date().toISOString();
    await this.persist();
    return { node: publicNode(node), token };
  }

  async revokeToken(nodeId: string): Promise<SatelliteNode> {
    const node = this.nodes.get(nodeId);
    if (!node) throw new HttpError(404, "Нода не найдена");
    node.tokenRevoked = true;
    node.online = false;
    node.state = node.roomId ? "offline" : "unassigned";
    node.updatedAt = new Date().toISOString();
    await this.persist();
    return publicNode(node);
  }

  async remove(nodeId: string): Promise<void> {
    if (!this.nodes.delete(nodeId)) throw new HttpError(404, "Нода не найдена");
    await this.persist();
  }

  authorize(nodeId: string, token: string): boolean {
    const node = this.nodes.get(nodeId);
    if (!node || node.tokenRevoked || !token) return false;
    const expected = Buffer.from(node.tokenHash, "hex");
    const actual = Buffer.from(hashToken(token), "hex");
    return timingSafeEqual(expected, actual);
  }

  connected(nodeId: string, capabilities: SatelliteCapabilities, firmware: string): SatelliteNode {
    const node = this.nodes.get(nodeId);
    if (!node) throw new HttpError(404, "Нода не найдена");
    node.online = true;
    node.state = node.roomId ? "idle" : "unassigned";
    node.capabilities = structuredClone(capabilities);
    node.firmware = firmware.slice(0, 80);
    return publicNode(node);
  }

  disconnected(nodeId: string): void {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    node.online = false;
    node.state = node.roomId ? "offline" : "unassigned";
    node.stream = null;
    node.sessionId = null;
  }

  setStream(nodeId: string, stream: SatelliteNode["stream"]): void {
    const node = this.nodes.get(nodeId);
    if (node) node.stream = stream;
  }

  setTelemetry(nodeId: string, telemetry: SatelliteTelemetry): void {
    const node = this.nodes.get(nodeId);
    if (node) node.telemetry = structuredClone(telemetry);
  }

  setSession(nodeId: string, sessionId: string | null, state: SatelliteNode["state"]): void {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    node.sessionId = sessionId;
    node.state = !node.roomId ? "unassigned" : node.online ? state : "offline";
  }

  async createIntegrationToken(): Promise<string> {
    const token = `gei_${randomBytes(32).toString("base64url")}`;
    this.integrationTokenHash = hashToken(token);
    await this.persist();
    return token;
  }

  authorizeIntegration(token: string): boolean {
    if (!this.integrationTokenHash || !token) return false;
    const expected = Buffer.from(this.integrationTokenHash, "hex");
    const actual = Buffer.from(hashToken(token), "hex");
    return timingSafeEqual(expected, actual);
  }

  private name(value: string): string {
    const name = value.trim();
    if (!name || name.length > 120) throw new HttpError(400, "Имя ноды должно содержать 1–120 символов");
    return name;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    const value: RegistryFile = { nodes: [...this.nodes.values()], integrationTokenHash: this.integrationTokenHash };
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
    await chmod(this.file, 0o600);
  }
}
