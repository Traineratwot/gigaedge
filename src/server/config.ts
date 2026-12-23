import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseDocument } from "yaml";
import type { AppConfig, AssistantAlias, AssistantAliasKind, ConfigUpdate, HaAccess, PublicAppConfig, SatelliteSettings } from "../shared/types";

const defaults: AppConfig = {
  haUrl: "http://127.0.0.1:8123",
  token: "",
  currentRoom: "",
  playbackDevice: "",
  captureDevice: "",
  autoStart: true,
  aliases: [],
  haAccess: { devices: [], areas: [] },
  satellite: {
    llmWorkersMin: 1,
    llmWorkersMax: 1,
    llmWorkerIdleTimeoutSeconds: 300,
    llmWorkerStartupTimeoutSeconds: 90,
    followUpTimeoutSeconds: 10,
    speechStartTimeoutSeconds: 8,
    utteranceTimeoutSeconds: 30,
    commandTimeoutSeconds: 90,
    playbackTimeoutSeconds: 60,
  },
};

function normalizeSatelliteSettings(value: unknown): SatelliteSettings {
  const candidate = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const number = (key: keyof SatelliteSettings, min: number, max: number): number => {
    const input = candidate[key] ?? defaults.satellite[key];
    if (typeof input !== "number" || !Number.isInteger(input) || input < min || input > max) {
      throw new Error(`Настройка ${key} должна быть целым числом в диапазоне ${min}–${max}`);
    }
    return input;
  };
  const result: SatelliteSettings = {
    llmWorkersMin: number("llmWorkersMin", 1, 2),
    llmWorkersMax: number("llmWorkersMax", 1, 2),
    llmWorkerIdleTimeoutSeconds: number("llmWorkerIdleTimeoutSeconds", 30, 86400),
    llmWorkerStartupTimeoutSeconds: number("llmWorkerStartupTimeoutSeconds", 10, 300),
    followUpTimeoutSeconds: number("followUpTimeoutSeconds", 0, 60),
    speechStartTimeoutSeconds: number("speechStartTimeoutSeconds", 2, 30),
    utteranceTimeoutSeconds: number("utteranceTimeoutSeconds", 5, 120),
    commandTimeoutSeconds: number("commandTimeoutSeconds", 10, 300),
    playbackTimeoutSeconds: number("playbackTimeoutSeconds", 5, 180),
  };
  if (result.llmWorkersMax < result.llmWorkersMin) throw new Error("llmWorkersMax не может быть меньше llmWorkersMin");
  return result;
}

function normalizeAliases(value: unknown): AssistantAlias[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 1_000) throw new Error("Список синонимов должен содержать не более 1000 записей");
  const result = new Map<string, AssistantAlias>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Некорректная запись синонимов");
    const candidate = item as Record<string, unknown>;
    const kind = candidate.kind as AssistantAliasKind;
    if (!(["device", "room", "action"] as const).includes(kind)) throw new Error("Неизвестный тип синонимов");
    if (typeof candidate.target !== "string" || !candidate.target.trim() || candidate.target.length > 200) {
      throw new Error("Исходное имя для синонимов должно содержать от 1 до 200 символов");
    }
    if (candidate.name !== undefined && typeof candidate.name !== "string") throw new Error("Имя для ассистента должно быть строкой");
    if (candidate.aliases !== undefined && (!Array.isArray(candidate.aliases) || candidate.aliases.length > 12)) {
      throw new Error("Для одного имени можно задать не более 12 синонимов");
    }
    const target = candidate.target.trim();
    const name = typeof candidate.name === "string" && candidate.name.trim() ? candidate.name.trim() : target;
    if (name.length > 160) throw new Error("Имя для ассистента слишком длинное");
    const aliases = [...new Set((candidate.aliases as unknown[] | undefined ?? []).map((alias) => {
      if (typeof alias !== "string" || alias.length > 160) throw new Error("Синоним должен быть строкой не длиннее 160 символов");
      return alias.trim();
    }).filter(Boolean))];
    result.set(`${kind}\0${target}`, { kind, target, name, aliases });
  }
  return [...result.values()];
}

function normalizeHaAccess(value: unknown): HaAccess {
  if (value === undefined) return { devices: [], areas: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Некорректные разрешения Home Assistant");
  const candidate = value as Record<string, unknown>;
  const list = (input: unknown, label: string): string[] => {
    if (input === undefined) return [];
    if (!Array.isArray(input) || input.length > 5_000) throw new Error(`${label} должен содержать не более 5000 записей`);
    return [...new Set(input.map((item) => {
      if (typeof item !== "string" || !item.trim() || item.length > 200) throw new Error(`${label} содержит некорректное имя`);
      return item.trim();
    }))];
  };
  return {
    devices: list(candidate.devices, "Список разрешённых устройств"),
    areas: list(candidate.areas, "Список разрешённых комнат"),
  };
}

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
        aliases: normalizeAliases(stored.aliases),
        haAccess: normalizeHaAccess(stored.haAccess),
        satellite: normalizeSatelliteSettings(stored.satellite),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    await this.persist();
  }

  get(): AppConfig {
    return {
      ...this.value,
      aliases: this.value.aliases.map((alias) => ({ ...alias, aliases: [...alias.aliases] })),
      haAccess: { devices: [...this.value.haAccess.devices], areas: [...this.value.haAccess.areas] },
      satellite: { ...this.value.satellite },
    };
  }

  async updateAliases(aliases: unknown): Promise<void> {
    this.value = { ...this.value, aliases: normalizeAliases(aliases) };
    await this.persist();
  }

  async updateHaAccess(access: unknown): Promise<HaAccess> {
    const haAccess = normalizeHaAccess(access);
    this.value = { ...this.value, haAccess };
    await this.persist();
    return { devices: [...haAccess.devices], areas: [...haAccess.areas] };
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
      satellite: { ...this.value.satellite },
      tlsFingerprint: (process.env.GIGAEDGE_TLS_FINGERPRINT ?? "").replace(/^SHA256\s+Fingerprint=/i, "").replace(/:/g, "").toUpperCase(),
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
    if (update.satellite !== undefined) {
      next.satellite = normalizeSatelliteSettings({ ...next.satellite, ...update.satellite });
    }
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
