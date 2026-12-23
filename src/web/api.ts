import type {
  AssistantAlias,
  AssistantStatus,
  AudioDevicesResponse,
  AudioKind,
  ConfigUpdate,
  HaAccess,
  HaTestResult,
  LogEntry,
  McpCatalog,
  PublicAppConfig,
  SatelliteNode,
  SatelliteNodeUpdate,
  SatelliteOverview,
  SatelliteToken,
  TextCommandResult,
} from "../shared/types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`);
  return payload;
}

function json(method: string, body?: unknown): RequestInit {
  if (body === undefined) return { method };
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export const api = {
  config: () => request<PublicAppConfig>("/api/config"),
  saveConfig: (update: ConfigUpdate) => request<PublicAppConfig>("/api/config", json("PUT", update)),
  testHa: (haUrl: string, token: string) => request<HaTestResult>("/api/ha/test", json("POST", { haUrl, token })),
  catalog: () => request<McpCatalog>("/api/ha/catalog"),
  saveAccess: (access: HaAccess) => request<{ ok: boolean; access: HaAccess }>("/api/ha/access", json("PUT", { access })),
  saveAliases: (aliases: AssistantAlias[]) => request<{ ok: boolean; aliases: AssistantAlias[] }>("/api/ha/aliases", json("PUT", { aliases })),
  audioDevices: () => request<AudioDevicesResponse>("/api/audio/devices"),
  testAudio: (kind: AudioKind, device: string, playbackDevice: string) =>
    request<{ ok: boolean; message: string }>("/api/audio/test", json("POST", { kind, device, playbackDevice })),
  status: () => request<AssistantStatus>("/api/assistant/status"),
  start: () => request<AssistantStatus>("/api/assistant/start", json("POST")),
  stop: () => request<AssistantStatus>("/api/assistant/stop", json("POST")),
  restart: () => request<AssistantStatus>("/api/assistant/restart", json("POST")),
  text: (command: string) => request<TextCommandResult>("/api/assistant/text", json("POST", { command })),
  satellites: () => request<SatelliteOverview>("/api/satellites"),
  createSatellite: (body: { nodeId: string; name: string; roomId: string; haAreaId: string }) =>
    request<SatelliteToken>("/api/satellites", json("POST", body)),
  updateSatellite: (nodeId: string, update: SatelliteNodeUpdate) =>
    request<SatelliteNode>(`/api/satellites/${nodeId}`, json("PATCH", update)),
  deleteSatellite: (nodeId: string) => request<{ ok: boolean }>(`/api/satellites/${nodeId}`, json("DELETE")),
  rotateSatelliteToken: (nodeId: string) => request<SatelliteToken>(`/api/satellites/${nodeId}/token`, json("POST")),
  revokeSatelliteToken: (nodeId: string) => request<SatelliteNode>(`/api/satellites/${nodeId}/revoke`, json("POST")),
  restartSatellite: (nodeId: string) => request<{ ok: boolean }>(`/api/satellites/${nodeId}/restart`, json("POST")),
  integrationToken: () => request<{ token: string }>("/api/satellites/integration-token", json("POST")),
  logs: () => request<LogEntry[]>("/api/logs?limit=1000"),
  clearLogs: () => request<{ ok: boolean }>("/api/logs", json("DELETE")),
};
