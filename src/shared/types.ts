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

export interface SatelliteSettings {
  llmWorkersMin: number;
  llmWorkersMax: number;
  llmWorkerIdleTimeoutSeconds: number;
  llmWorkerStartupTimeoutSeconds: number;
  followUpTimeoutSeconds: number;
  speechStartTimeoutSeconds: number;
  utteranceTimeoutSeconds: number;
  commandTimeoutSeconds: number;
  playbackTimeoutSeconds: number;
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
  satellite: SatelliteSettings;
}

export interface PublicAppConfig {
  haUrl: string;
  hasToken: boolean;
  currentRoom: string;
  playbackDevice: string;
  captureDevice: string;
  autoStart: boolean;
  configured: boolean;
  satellite: SatelliteSettings;
  tlsFingerprint: string;
}

export interface ConfigUpdate {
  haUrl?: string;
  token?: string;
  currentRoom?: string;
  playbackDevice?: string;
  captureDevice?: string;
  autoStart?: boolean;
  satellite?: Partial<SatelliteSettings>;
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

export const SATELLITE_PROTOCOL_VERSION = 1;

export type SatelliteState = "offline" | "unassigned" | "idle" | "starting" | "listening" | "processing" | "speaking" | "error";
export type SatelliteCodec = "opus" | "pcm16";

export interface SatelliteCapabilities {
  microphone: boolean;
  speaker: boolean;
  opus: boolean;
  capture_sample_rates: number[];
  playback_sample_rates: number[];
  sound_effects: boolean;
  rtcp: boolean;
}

export interface SatelliteTelemetry {
  rssi?: number;
  jitterMs?: number;
  rttMs?: number;
  packetsLost?: number;
  bufferMs?: number;
  cpuPercent?: number;
  memoryBytes?: number;
  updatedAt: string;
}

export interface SatelliteStream {
  codec: SatelliteCodec;
  capturePort: number;
  capturePayloadType: number;
  captureSsrc: number;
  playbackHost: string | null;
  playbackPort: number | null;
  playbackPayloadType: number;
  playbackSsrc: number;
}

export interface SatelliteNode {
  nodeId: string;
  name: string;
  roomId: string;
  haAreaId: string;
  microphone: boolean;
  speaker: boolean;
  soundEffectsEnabled: boolean;
  volume: number;
  speakerMute: boolean;
  createdAt: string;
  updatedAt: string;
  online: boolean;
  state: SatelliteState;
  firmware: string;
  capabilities: SatelliteCapabilities | null;
  telemetry: SatelliteTelemetry | null;
  stream: SatelliteStream | null;
  sessionId: string | null;
}

export interface SatelliteNodeUpdate {
  name?: string;
  roomId?: string;
  haAreaId?: string;
  microphone?: boolean;
  speaker?: boolean;
  soundEffectsEnabled?: boolean;
  volume?: number;
  speakerMute?: boolean;
}

export interface SatelliteToken {
  node: SatelliteNode;
  token: string;
}

export type SatelliteSessionState = "starting" | "listening" | "processing" | "speaking" | "follow_up" | "closed" | "error";

export interface SatelliteSession {
  sessionId: string;
  nodeId: string;
  roomId: string;
  workerId: string | null;
  state: SatelliteSessionState;
  command: string | null;
  answer: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SatelliteWorker {
  workerId: string;
  pid: number | null;
  state: "starting" | "idle" | "loading" | "busy" | "error";
  sessionId: string | null;
  roomId: string;
  memoryRssBytes: number;
  peakMemoryRssBytes: number;
  startedAt: string | null;
}

export interface SatelliteOverview {
  nodes: SatelliteNode[];
  sessions: SatelliteSession[];
  workers: SatelliteWorker[];
}

export interface SatelliteMessage {
  protocol_version: number;
  message_id: string;
  type: string;
  node_id: string;
  session_id?: string;
  playback_id?: string;
  [key: string]: unknown;
}
