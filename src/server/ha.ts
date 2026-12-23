import { parse } from "yaml";
import { haApiUrl, haMcpUrl } from "./config";
import type { AssistantAlias, AssistantAliasKind, HaAccess, HaDevice, HaTestResult, McpCatalog, McpTool } from "../shared/types";

interface McpPayload {
  result?: Record<string, unknown>;
  error?: { message?: string };
}

interface McpReply {
  result: Record<string, unknown>;
  sessionId: string;
}

interface HaState {
  entity_id?: unknown;
  state?: unknown;
  attributes?: unknown;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function parseMcpResponse(body: string): McpPayload {
  const candidates = body.trimStart().startsWith("{")
    ? [body]
    : body.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
  for (const candidate of candidates) {
    if (!candidate) continue;
    const payload = JSON.parse(candidate) as McpPayload;
    if (payload.error) throw new Error(payload.error.message ?? "MCP Server отклонил запрос");
    if (payload.result) return payload;
  }
  throw new Error("MCP Server вернул пустой ответ");
}

async function mcpRequest(
  baseUrl: string,
  token: string,
  method: string,
  params: Record<string, unknown>,
  sessionId = "",
): Promise<McpReply> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  const response = await fetch(haMcpUrl(baseUrl), {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) {
    throw new Error("MCP endpoint не найден. Добавьте интеграцию Model Context Protocol Server в HA");
  }
  if (!response.ok) throw new Error(`MCP Server вернул HTTP ${response.status}`);
  const payload = parseMcpResponse(await response.text());
  return { result: payload.result ?? {}, sessionId: response.headers.get("mcp-session-id") ?? sessionId };
}

async function mcpNotification(baseUrl: string, token: string, sessionId: string): Promise<void> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  const response = await fetch(haMcpUrl(baseUrl), {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`MCP Server вернул HTTP ${response.status} при подтверждении инициализации`);
}

async function haStates(baseUrl: string, token: string): Promise<HaState[]> {
  const response = await fetch(`${haApiUrl(baseUrl)}states`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401 || response.status === 403) throw new Error("Home Assistant отклонил токен");
  if (!response.ok) throw new Error(`Home Assistant API вернул HTTP ${response.status}`);
  const value: unknown = await response.json();
  if (!Array.isArray(value)) throw new Error("Home Assistant вернул некорректный список состояний");
  return value as HaState[];
}

export interface HaVerifiedState {
  entityId: string;
  state: string;
}

export async function verifyPowerStates(
  baseUrl: string,
  token: string,
  entityIds: string[],
  expectedState: "on" | "off",
): Promise<{ matches: boolean; states: HaVerifiedState[] }> {
  let verified: HaVerifiedState[] = [];
  for (let attempt = 0; attempt < 10; attempt++) {
    const states = await haStates(baseUrl, token);
    verified = entityIds.map((entityId) => ({
      entityId,
      state: String(states.find((candidate) => candidate.entity_id === entityId)?.state ?? "not_found").toLowerCase(),
    }));
    if (verified.every((candidate) => candidate.state === expectedState)) return { matches: true, states: verified };
    if (attempt < 9) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { matches: false, states: verified };
}

function mcpText(result: Record<string, unknown>): string {
  const content = result.content;
  if (!Array.isArray(content)) return "";
  return content.map((item) => {
    const entry = object(item);
    if (entry.type !== "text" || typeof entry.text !== "string") return "";
    try {
      const parsed: unknown = JSON.parse(entry.text);
      const textResult = object(parsed).result;
      return typeof textResult === "string" ? textResult : entry.text;
    } catch {
      return entry.text;
    }
  }).filter(Boolean).join("\n");
}

function normalized(value: string): string {
  return value.toLocaleLowerCase("ru-RU").replace(/ё/g, "е").replace(/[\s-]+/g, " ").trim();
}

function contextDevices(context: string): Array<Record<string, unknown>> {
  const start = context.search(/^-\s+names\s*:/m);
  if (start < 0) return [];
  try {
    const value: unknown = parse(context.slice(start));
    return Array.isArray(value) ? value.map(object) : [];
  } catch {
    return [];
  }
}

function aliasFor(aliases: AssistantAlias[], kind: AssistantAliasKind, target: string): AssistantAlias | undefined {
  return aliases.find((alias) => alias.kind === kind && alias.target === target);
}

export async function fetchMcpCatalog(baseUrl: string, token: string, aliases: AssistantAlias[], access: HaAccess): Promise<McpCatalog> {
  if (!token) throw new Error("Сначала сохраните долгоживущий токен Home Assistant");
  const initialized = await mcpRequest(baseUrl, token, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "gigaedge-web", version: "0.1.0" },
  });
  await mcpNotification(baseUrl, token, initialized.sessionId);
  const [toolsReply, states] = await Promise.all([
    mcpRequest(baseUrl, token, "tools/list", {}, initialized.sessionId),
    haStates(baseUrl, token),
  ]);
  const liveContextTool = Array.isArray(toolsReply.result.tools)
    ? toolsReply.result.tools.map(object).find((tool) => typeof tool.name === "string" && tool.name.endsWith("GetLiveContext"))
    : undefined;
  let context = "";
  if (typeof liveContextTool?.name === "string") {
    const live = await mcpRequest(baseUrl, token, "tools/call", {
      name: liveContextTool.name,
      arguments: {},
    }, initialized.sessionId);
    context = mcpText(live.result);
  }

  const mappedDevices: HaDevice[] = contextDevices(context).map((device, index) => {
    const names = Array.isArray(device.names) ? device.names.filter((name): name is string => typeof name === "string") : [];
    const name = typeof device.names === "string" ? device.names : names[0] ?? `Устройство ${index + 1}`;
    const domain = typeof device.domain === "string" ? device.domain : "unknown";
    const areas = Array.isArray(device.areas) ? device.areas.filter((area): area is string => typeof area === "string") : [];
    const area = typeof device.areas === "string" ? device.areas : areas.join(", ");
    const state = states.find((candidate) => {
      if (typeof candidate.entity_id !== "string" || !candidate.entity_id.startsWith(`${domain}.`)) return false;
      const friendlyName = object(candidate.attributes).friendly_name;
      return typeof friendlyName === "string" && (normalized(friendlyName) === normalized(name) || names.some((item) => normalized(item) === normalized(friendlyName)));
    });
    const alias = aliasFor(aliases, "device", name);
    return {
      id: typeof state?.entity_id === "string" ? state.entity_id : `${domain}:${name}:${area}`,
      name,
      domain,
      state: String(state?.state ?? device.state ?? "unknown"),
      area,
      attributes: { ...object(device.attributes), ...object(state?.attributes) },
      assistantName: alias?.name ?? name,
      aliases: alias?.aliases ?? [],
      allowed: access.devices.includes(name),
    };
  });
  const devicesById = new Map<string, HaDevice>();
  for (const device of mappedDevices) {
    if (!devicesById.has(device.id)) devicesById.set(device.id, device);
  }
  const devices = [...devicesById.values()]
    .sort((left, right) => `${left.area}\0${left.name}`.localeCompare(`${right.area}\0${right.name}`, "ru"));

  const areaNames = [...new Set(devices.map((device) => device.area).filter(Boolean))].sort((left, right) => left.localeCompare(right, "ru"));
  const areas = areaNames.map((name) => {
    const alias = aliasFor(aliases, "room", name);
    const areaDevices = devices.filter((device) => device.area === name);
    const allowedDeviceCount = areaDevices.filter((device) => device.allowed).length;
    return {
      name,
      deviceCount: areaDevices.length,
      allowedDeviceCount,
      assistantName: alias?.name ?? name,
      aliases: alias?.aliases ?? [],
      allowed: areaDevices.length > 0 && allowedDeviceCount === areaDevices.length,
    };
  });
  const tools: McpTool[] = (Array.isArray(toolsReply.result.tools) ? toolsReply.result.tools : []).map(object).map((tool) => {
    const name = typeof tool.name === "string" ? tool.name : "unknown";
    const alias = aliasFor(aliases, "action", name);
    return {
      name,
      description: typeof tool.description === "string" ? tool.description : "",
      inputSchema: Object.keys(object(tool.inputSchema)).length > 0 ? object(tool.inputSchema) : null,
      assistantName: alias?.name ?? name,
      aliases: alias?.aliases ?? [],
    };
  });
  const serverInfo = object(initialized.result.serverInfo);
  return {
    fetchedAt: new Date().toISOString(),
    protocolVersion: typeof initialized.result.protocolVersion === "string" ? initialized.result.protocolVersion : "unknown",
    serverName: typeof serverInfo.name === "string" ? serverInfo.name : "Home Assistant MCP",
    serverVersion: typeof serverInfo.version === "string" ? serverInfo.version : "unknown",
    devices,
    areas,
    tools,
    context,
  };
}

export async function testHomeAssistant(baseUrl: string, token: string): Promise<HaTestResult> {
  if (!token) throw new Error("Введите долгоживущий токен Home Assistant");
  const response = await fetch(haApiUrl(baseUrl), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401 || response.status === 403) throw new Error("Home Assistant отклонил токен");
  if (!response.ok) throw new Error(`Home Assistant API вернул HTTP ${response.status}`);
  await mcpRequest(baseUrl, token, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "gigaedge-web", version: "0.1.0" },
  });
  return { ok: true, message: "Home Assistant и MCP Server доступны" };
}
