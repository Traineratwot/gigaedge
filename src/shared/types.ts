export type AudioKind = "playback" | "capture";
export type AssistantLifecycle = "stopped" | "starting" | "running" | "stopping" | "error";
export type LogLevel = "info" | "warn" | "error";

export type AssistantAliasKind = "device" | "room" | "action";

export interface AssistantAlias {
  kind: AssistantAliasKind;
  target: string;
  name: string;
  aliases: string[];
}

export interface HaAccess {
  devices: string[];
  areas: string[];
}

export interface AppConfig {
  haUrl: string;
  token: string;
  currentRoom: string;
  playbackDevice: string;
  captureDevice: string;
  autoStart: boolean;
  aliases: AssistantAlias[];
  haAccess: HaAccess;
}

export interface PublicAppConfig {
  haUrl: string;
  hasToken: boolean;
  currentRoom: string;
  playbackDevice: string;
  captureDevice: string;
  autoStart: boolean;
  configured: boolean;
}

export interface ConfigUpdate {
  haUrl?: string;
  token?: string;
  currentRoom?: string;
  playbackDevice?: string;
  captureDevice?: string;
  autoStart?: boolean;
}

export interface AudioDevice {
  id: string;
  card: number;
  device: number;
  cardName: string;
  deviceName: string;
  description: string;
}

export interface AudioDevicesResponse {
  available: boolean;
  playback: AudioDevice[];
  capture: AudioDevice[];
  error: string | null;
}

export interface LogEntry {
  id: number;
  timestamp: string;
  level: LogLevel;
  source: string;
  message: string;
}

export interface AssistantStatus {
  state: AssistantLifecycle;
  pid: number | null;
  uptimeSeconds: number;
  starts: number;
  restarts: number;
  exitCode: number | null;
  lastError: string | null;
  lastCommand: string | null;
  lastAnswer: string | null;
  haConnected: boolean;
  modelLoaded: boolean;
  cpuPercent: number;
  memoryRssBytes: number;
  demoAvailable: boolean;
  modelsAvailable: boolean;
}

export interface TextCommandResult {
  command: string;
  answer: string | null;
  exitCode: number;
}

export interface HaTestResult {
  ok: boolean;
  message: string;
}

export interface HaDevice {
  id: string;
  name: string;
  domain: string;
  state: string;
  area: string;
  attributes: Record<string, unknown>;
  assistantName: string;
  aliases: string[];
  allowed: boolean;
}

export interface HaArea {
  name: string;
  deviceCount: number;
  allowedDeviceCount: number;
  assistantName: string;
  aliases: string[];
  allowed: boolean;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown> | null;
  assistantName: string;
  aliases: string[];
}

export interface McpCatalog {
  fetchedAt: string;
  protocolVersion: string;
  serverName: string;
  serverVersion: string;
  devices: HaDevice[];
  areas: HaArea[];
  tools: McpTool[];
  context: string;
}
