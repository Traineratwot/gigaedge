import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseDocument } from "yaml";
import type { AppConfig, ConfigUpdate, PublicAppConfig } from "../shared/types";

const defaults: AppConfig = {
  haUrl: "http://127.0.0.1:8123",
  token: "",
  currentRoom: "",
  playbackDevice: "",
  captureDevice: "",
  autoStart: true,
};

export function normalizeHaUrl(input: string): string {
  const value = input.trim();
  if (!value) {
    throw new Error("Укажите адрес Home Assistant");
  }
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Адрес Home Assistant должен использовать HTTP или HTTPS");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Адрес Home Assistant содержит неподдерживаемые компоненты");
  }
  let path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/api/mcp/assist")) {
    path = path.slice(0, -"/api/mcp/assist".length);
  }
  url.pathname = path;
  return url.toString().replace(/\/$/, "");
}

export function haApiUrl(baseUrl: string): string {
  return `${normalizeHaUrl(baseUrl)}/api/`;
}

export function haMcpUrl(baseUrl: string): string {
  return `${normalizeHaUrl(baseUrl)}/api/mcp/assist`;
}

export function validateAudioDevice(value: string, fieldName: string): string {
  const device = value.trim();
  if (device && !/^(?:hw:\d+,\d+|pipewire)$/.test(device)) {
    throw new Error(`${fieldName} должно иметь вид hw:N,M или pipewire`);
  }
  return device;
}

export class ConfigStore {
  private readonly file: string;
  private value: AppConfig = { ...defaults };

  constructor(private readonly dataDir: string) {
    this.file = join(dataDir, "config.json");
  }

  async init(): Promise<void> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    try {
      const stored = JSON.parse(await readFile(this.file, "utf8")) as Partial<AppConfig>;
      this.value = {
        haUrl: normalizeHaUrl(stored.haUrl ?? defaults.haUrl),
        token: typeof stored.token === "string" ? stored.token : "",
        currentRoom: typeof stored.currentRoom === "string" ? stored.currentRoom : "",
        playbackDevice: validateAudioDevice(stored.playbackDevice ?? "", "Устройство вывода"),
        captureDevice: validateAudioDevice(stored.captureDevice ?? "", "Устройство ввода"),
        autoStart: stored.autoStart ?? true,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    await this.persist();
  }

  get(): AppConfig {
    return { ...this.value };
  }

  public(): PublicAppConfig {
    return {
      haUrl: this.value.haUrl,
      hasToken: Boolean(this.value.token),
      currentRoom: this.value.currentRoom,
      playbackDevice: this.value.playbackDevice,
      captureDevice: this.value.captureDevice,
      autoStart: this.value.autoStart,
      configured: this.configured(),
    };
  }

  configured(): boolean {
    return Boolean(
      this.value.haUrl &&
      this.value.token &&
      this.value.playbackDevice &&
      this.value.captureDevice,
    );
  }

  async update(update: ConfigUpdate): Promise<PublicAppConfig> {
    const next = { ...this.value };
    if (update.haUrl !== undefined) next.haUrl = normalizeHaUrl(update.haUrl);
    if (update.token?.trim()) next.token = update.token.trim();
    if (update.currentRoom !== undefined) {
      if (update.currentRoom.length > 120) throw new Error("Название комнаты слишком длинное");
      next.currentRoom = update.currentRoom.trim();
    }
    if (update.playbackDevice !== undefined) {
      next.playbackDevice = validateAudioDevice(update.playbackDevice, "Устройство вывода");
    }
    if (update.captureDevice !== undefined) {
      next.captureDevice = validateAudioDevice(update.captureDevice, "Устройство ввода");
    }
    if (update.autoStart !== undefined) next.autoStart = Boolean(update.autoStart);
    this.value = next;
    await this.persist();
    return this.public();
  }

  async applyModelConfig(modelDir: string): Promise<void> {
    const file = join(modelDir, "function_calling", "model", "config.yaml");
    const document = parseDocument(await readFile(file, "utf8"));
    const root = document.toJS() as Array<{ type?: unknown }> | { nodes?: Array<{ type?: unknown }> };
    const nodes = Array.isArray(root) ? root : root.nodes;
    if (!nodes) throw new Error("В конфигурации модели не найден массив nodes");
    const index = nodes.findIndex((node) => node.type === "ha_catalog");
    if (index < 0) {
      throw new Error("В конфигурации модели не найден узел ha_catalog");
    }
    const path = Array.isArray(root) ? [index] : ["nodes", index];
    document.setIn([...path, "params", "current_room"], this.value.currentRoom);
    await writeFile(file, document.toString(), "utf8");
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.value, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
    await chmod(this.file, 0o600);
  }
}
