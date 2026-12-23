import { parse, stringify } from "yaml";
import type { AssistantAlias, AssistantAliasKind, HaAccess, LogLevel } from "../shared/types";
import { haMcpUrl } from "./config";
import { verifyPowerStates } from "./ha";
import { readBody } from "./http";

type ProxyLogger = (level: LogLevel, message: string) => void;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function normalized(value: string): string {
  return value.toLocaleLowerCase("ru-RU").replace(/ё/g, "е").replace(/[\s-]+/g, " ").trim();
}

function vocabulary(aliases: AssistantAlias[], access?: HaAccess): string {
  const labels: Record<AssistantAliasKind, string> = { device: "Устройство", room: "Комната", action: "Действие" };
  const visibleAliases = access ? aliases.filter((alias) => {
    if (alias.kind === "action") return true;
    if (alias.kind === "device") return access.devices.includes(alias.target);
    return access.areas.includes(alias.target);
  }) : aliases;
  const lines = visibleAliases.filter((alias) => alias.name !== alias.target || alias.aliases.length > 0).map((alias) => {
    const synonyms = alias.aliases.length > 0 ? `; синонимы: ${alias.aliases.join(", ")}` : "";
    return `- ${labels[alias.kind]} "${alias.target}": имя для ассистента "${alias.name}"${synonyms}`;
  });
  if (lines.length === 0) return "";
  return `\n\nЛокальный словарь GigaEdge. Понимай эти имена и синонимы как указанные объекты Home Assistant; при MCP-вызовах допустимо использовать любое из них:\n${lines.join("\n")}\n\nПравила выбора: выполняй действие только над одним устройством, точно соответствующим названию и комнате в запросе пользователя. Не вызывай действия для устройств других комнат, не подставляй похожие устройства и не выполняй несколько действий вместо одного запрошенного.`;
}

function hiddenContextDevice(value: unknown): boolean {
  const device = object(value);
  if (device.domain !== "switch") return false;
  if (device.state === "unavailable") return true;
  const name = normalized(typeof device.names === "string" ? device.names : "");
  if (name.includes("slzb-06")) return true;
  if (/^(?:air conditioner|кондиционер 2)\b/.test(name) && !name.endsWith("ac power")) return true;
  return /(?:do not disturb|auto off|led indicator|flip indicator light|led disabled night|power outage memory|permit join)$/.test(name);
}

function contextDeviceName(device: Record<string, unknown>): string {
  const names = Array.isArray(device.names) ? device.names : [];
  return typeof device.names === "string" ? device.names : typeof names[0] === "string" ? names[0] : "";
}

function renameContext(text: string, aliases: AssistantAlias[], access: HaAccess): string {
  const start = text.search(/^-\s+names\s*:/m);
  if (start < 0) return text;
  try {
    const parsed: unknown = parse(text.slice(start));
    if (!Array.isArray(parsed)) return text.slice(0, start);
    const devices = parsed.filter((value) => {
      const device = object(value);
      return !hiddenContextDevice(value) && access.devices.includes(contextDeviceName(device));
    }).map((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      const device = { ...value as Record<string, unknown> };
      const target = contextDeviceName(device);
      const deviceAlias = aliases.find((alias) => alias.kind === "device" && alias.target === target);
      if (deviceAlias && deviceAlias.name !== target) device.names = deviceAlias.name;
      const area = typeof device.areas === "string" ? device.areas : "";
      const roomAlias = aliases.find((alias) => alias.kind === "room" && alias.target === area);
      if (roomAlias && roomAlias.name !== area) device.areas = roomAlias.name;
      return device;
    });
    return `${text.slice(0, start)}${stringify(devices)}`;
  } catch {
    return text.slice(0, start);
  }
}

function appendVocabulary(text: string, aliases: AssistantAlias[], access: HaAccess): string {
  const suffix = vocabulary(aliases, access);
  const append = (context: string): string => `${renameContext(context, aliases, access)}${suffix}`;
  try {
    const parsed: unknown = JSON.parse(text);
    const result = object(parsed).result;
    if (typeof result === "string") return JSON.stringify({ ...object(parsed), result: append(result) });
  } catch {
    return append(text);
  }
  return append(text);
}

function translateName(value: string, kind: "device" | "room", aliases: AssistantAlias[]): string {
  const sought = normalized(value);
  const match = aliases.find((alias) => alias.kind === kind && [alias.target, alias.name, ...alias.aliases].some((name) => normalized(name) === sought));
  return match?.target ?? value;
}

function translateValue(value: unknown, key: string, aliases: AssistantAlias[]): unknown {
  if (Array.isArray(value)) return value.map((item) => translateValue(item, key, aliases));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([childKey, child]) => [childKey, translateValue(child, childKey, aliases)]));
  }
  if (typeof value !== "string") return value;
  if (key === "name" || key === "names") return translateName(value, "device", aliases);
  if (key === "area" || key === "areas") return translateName(value, "room", aliases);
  return value;
}

function prepareRequest(message: Record<string, unknown>, aliases: AssistantAlias[]): Record<string, unknown> {
  if (message.method !== "tools/call") return message;
  const params = object(message.params);
  return {
    ...message,
    params: {
      ...params,
      arguments: translateValue(object(params.arguments), "", aliases),
    },
  };
}

function accessTargetViolation(message: Record<string, unknown>, outgoing: Record<string, unknown>, access: HaAccess): string | null {
  if (message.method !== "tools/call") return null;
  const toolName = object(outgoing.params).name;
  if (typeof toolName === "string" && toolName.endsWith("GetLiveContext")) return null;
  const devices = new Set<string>();
  const areas = new Set<string>();
  let hasTarget = false;
  let hasAllowedDevice = false;
  const visit = (value: unknown, key: string): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, key);
      return;
    }
    if (value && typeof value === "object") {
      for (const [childKey, child] of Object.entries(value)) visit(child, childKey);
      return;
    }
    if (typeof value !== "string" || !value) return;
    if (key === "name" || key === "names") {
      hasTarget = true;
      if (access.devices.includes(value)) hasAllowedDevice = true;
      else devices.add(value);
    }
    if (key === "area" || key === "areas") {
      hasTarget = true;
      if (!access.areas.includes(value)) areas.add(value);
    }
  };
  visit(object(outgoing.params).arguments, "");
  if (devices.size > 0 || (areas.size > 0 && !hasAllowedDevice)) {
    const blockedAreas = hasAllowedDevice ? [] : [...areas].map((name) => `комната «${name}»`);
    const targets = [[...devices].map((name) => `устройство «${name}»`), blockedAreas].flat();
    return `Вызов отклонён: ${targets.join(", ")} не разрешены в разделе «Дом и MCP». Действие над скрытыми объектами запрещено.`;
  }
  if (powerAction(message) && !hasTarget) {
    return "Вызов отклонён: действие без явно указанного устройства или комнаты могло бы затронуть скрытые объекты.";
  }
  return null;
}

interface ActionTargets {
  success: string[];
  failed: string[];
}

function actionPayloads(result: Record<string, unknown>): unknown[] {
  const payloads: unknown[] = [result.structuredContent];
  if (!Array.isArray(result.content)) return payloads;
  for (const item of result.content) {
    const content = object(item);
    if (content.type !== "text" || typeof content.text !== "string") continue;
    try {
      const parsed: unknown = JSON.parse(content.text);
      payloads.push(parsed);
      const nested = object(parsed).result;
      if (typeof nested === "string") {
        try {
          payloads.push(JSON.parse(nested));
        } catch {
          payloads.push(nested);
        }
      }
    } catch {
      payloads.push(content.text);
    }
  }
  return payloads;
}

function actionTargets(result: Record<string, unknown>): ActionTargets {
  const success = new Set<string>();
  const failed = new Set<string>();
  for (const payload of actionPayloads(result)) {
    const data = object(object(payload).data);
    for (const [key, target] of [["success", success], ["failed", failed]] as const) {
      const entries = data[key];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const candidate = object(entry);
        const id = candidate.id;
        if (candidate.type === "entity" && typeof id === "string" && id.includes(".")) target.add(id);
      }
    }
  }
  return { success: [...success], failed: [...failed] };
}

function powerAction(message: Record<string, unknown>): "on" | "off" | null {
  if (message.method !== "tools/call") return null;
  const name = object(message.params).name;
  if (typeof name !== "string") return null;
  if (name.endsWith("HassTurnOn")) return "on";
  if (name.endsWith("HassTurnOff")) return "off";
  return null;
}

function requestedDevices(command: string, aliases: AssistantAlias[]): AssistantAlias[] {
  const sought = normalized(command);
  if (!sought) return [];
  return aliases.filter((alias) => {
    if (alias.kind !== "device") return false;
    return [alias.target, alias.name, ...alias.aliases].some((name) => {
      const candidate = normalized(name);
      return candidate.length >= 3 && sought.includes(candidate);
    });
  });
}

function actionTargetMismatch(
  message: Record<string, unknown>,
  outgoing: Record<string, unknown>,
  command: string,
  aliases: AssistantAlias[],
): string | null {
  if (!powerAction(message)) return null;
  const requested = requestedDevices(command, aliases);
  if (requested.length === 0) return null;
  const name = object(object(outgoing.params).arguments).name;
  if (typeof name === "string" && requested.some((alias) => alias.target === name)) return null;
  return `Вызов отклонён: команда «${command}» относится к ${requested.map((alias) => alias.name).join(", ")}, а модель выбрала ${typeof name === "string" ? name : "другую цель"}. Действие над посторонним устройством запрещено.`;
}

function actionFailure(result: Record<string, unknown>, message: string): Record<string, unknown> {
  return { ...result, content: [{ type: "text", text: JSON.stringify({ result: message }) }], isError: true };
}

async function verifyActionResult(
  message: Record<string, unknown>,
  result: Record<string, unknown>,
  baseUrl: string,
  token: string,
  log: ProxyLogger,
): Promise<Record<string, unknown>> {
  const expectedState = powerAction(message);
  if (!expectedState || result.isError === true) return result;
  const targets = actionTargets(result);
  if (targets.failed.length > 0) {
    const text = `Проверка GigaEdge: Home Assistant сообщил о неудаче для ${targets.failed.join(", ")}. Не утверждай, что действие выполнено.`;
    log("warn", text);
    return actionFailure(result, text);
  }
  const entityIds = targets.success.filter((id) => /^(?:switch|light)\./.test(id));
  if (entityIds.length === 0) {
    if (targets.success.length > 0) return result;
    const text = "Проверка GigaEdge: Home Assistant не подтвердил ни одного затронутого выключателя или светильника. Команда не выполнена; не сообщай пользователю об успехе.";
    log("warn", text);
    return actionFailure(result, text);
  }

  const action = expectedState === "on" ? "включения" : "выключения";
  try {
    const verification = await verifyPowerStates(baseUrl, token, entityIds, expectedState);
    const states = verification.states.map((candidate) => `${candidate.entityId}=${candidate.state}`).join(", ");
    if (!verification.matches) {
      const text = `Проверка GigaEdge: команда ${action} НЕ выполнена. Ожидалось состояние ${expectedState}, фактически: ${states}. Не утверждай, что действие выполнено; скажи пользователю, что устройство не изменило состояние.`;
      log("warn", text);
      return actionFailure(result, text);
    }
    const text = `Проверка GigaEdge: команда ${action} выполнена и подтверждена фактическим состоянием Home Assistant: ${states}.`;
    log("info", text);
    return result;
  } catch (error) {
    const text = `Проверка GigaEdge: не удалось подтвердить фактическое состояние после команды ${action}: ${String(error)}. Действие неподтверждено; не сообщай пользователю об успехе.`;
    log("warn", text);
    return actionFailure(result, text);
  }
}

function localizeName(value: string, kind: "device" | "room", aliases: AssistantAlias[]): string {
  return aliases.find((alias) => alias.kind === kind && alias.target === value)?.name ?? value;
}

function localizeActionValue(value: unknown, aliases: AssistantAlias[]): unknown {
  if (Array.isArray(value)) return value.map((item) => localizeActionValue(item, aliases));
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>).map(([key, child]) => {
    if (key === "name" && typeof child === "string") {
      const type = (value as Record<string, unknown>).type;
      if (type === "entity") return [key, localizeName(child, "device", aliases)];
      if (type === "area") return [key, localizeName(child, "room", aliases)];
    }
    return [key, localizeActionValue(child, aliases)];
  });
  return Object.fromEntries(entries);
}

function localizeActionResult(
  message: Record<string, unknown>,
  result: Record<string, unknown>,
  aliases: AssistantAlias[],
): Record<string, unknown> {
  if (!powerAction(message)) return result;
  const localized = { ...result };
  if (localized.structuredContent) localized.structuredContent = localizeActionValue(localized.structuredContent, aliases);
  if (Array.isArray(localized.content)) {
    localized.content = localized.content.map((value) => {
      const content = object(value);
      if (content.type !== "text" || typeof content.text !== "string") return value;
      try {
        return { ...content, text: JSON.stringify(localizeActionValue(JSON.parse(content.text), aliases)) };
      } catch {
        return value;
      }
    });
  }
  return localized;
}

function transformResult(message: Record<string, unknown>, result: Record<string, unknown>, aliases: AssistantAlias[], access: HaAccess): Record<string, unknown> {
  if (message.method === "tools/list" && Array.isArray(result.tools)) {
    return {
      ...result,
      tools: result.tools.map((value) => {
        const tool = object(value);
        const alias = aliases.find((item) => item.kind === "action" && item.target === tool.name);
        if (!alias) return value;
        const description = typeof tool.description === "string" ? tool.description : "";
        return { ...tool, description: `${description}${vocabulary([alias], access)}` };
      }),
    };
  }
  if (message.method === "resources/read" && Array.isArray(result.contents)) {
    return {
      ...result,
      contents: result.contents.map((value) => {
        const content = object(value);
        return typeof content.text === "string" ? { ...content, text: appendVocabulary(content.text, aliases, access) } : value;
      }),
    };
  }
  const params = object(message.params);
  if (message.method === "tools/call" && typeof params.name === "string" && params.name.endsWith("GetLiveContext") && Array.isArray(result.content)) {
    return {
      ...result,
      content: result.content.map((value) => {
        const content = object(value);
        return typeof content.text === "string" ? { ...content, text: appendVocabulary(content.text, aliases, access) } : value;
      }),
    };
  }
  return localizeActionResult(message, result, aliases);
}

async function transformBody(
  body: string,
  message: Record<string, unknown>,
  aliases: AssistantAlias[],
  access: HaAccess,
  baseUrl: string,
  token: string,
  log: ProxyLogger,
): Promise<string> {
  if (!body) return body;
  const transform = async (json: string): Promise<string> => {
    const payload = JSON.parse(json) as Record<string, unknown>;
    if (payload.result && typeof payload.result === "object" && !Array.isArray(payload.result)) {
      let result = transformResult(message, payload.result as Record<string, unknown>, aliases, access);
      result = await verifyActionResult(message, result, baseUrl, token, log);
      payload.result = result;
    }
    return JSON.stringify(payload);
  };
  if (body.trimStart().startsWith("{")) return transform(body);
  const lines = body.split("\n");
  const transformed = await Promise.all(lines.map(async (line) => line.startsWith("data:") ? `data: ${await transform(line.slice(5).trim())}` : line));
  return transformed.join("\n");
}

export async function proxyMcp(
  request: Request,
  baseUrl: string,
  token: string,
  aliases: AssistantAlias[],
  access: HaAccess,
  log: ProxyLogger = () => {},
  getCommand: () => string = () => "",
): Promise<Response> {
  const message = await readBody(request);
  const outgoing = prepareRequest(message, aliases);
  if (powerAction(message)) {
    const params = object(outgoing.params);
    log("info", `Вызов ${String(params.name)}: ${JSON.stringify(object(params.arguments))}`);
  }
  const mismatch = actionTargetMismatch(message, outgoing, getCommand(), aliases);
  if (mismatch) {
    log("warn", mismatch);
    return Response.json({ jsonrpc: "2.0", id: message.id ?? null, result: actionFailure({}, mismatch) });
  }
  const accessViolation = accessTargetViolation(message, outgoing, access);
  if (accessViolation) {
    log("warn", accessViolation);
    return Response.json({ jsonrpc: "2.0", id: message.id ?? null, result: actionFailure({}, accessViolation) });
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  const sessionId = request.headers.get("mcp-session-id");
  const protocolVersion = request.headers.get("mcp-protocol-version");
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  if (protocolVersion) headers["MCP-Protocol-Version"] = protocolVersion;
  const response = await fetch(haMcpUrl(baseUrl), {
    method: "POST",
    headers,
    body: JSON.stringify(outgoing),
    signal: AbortSignal.timeout(90_000),
  });
  const body = await transformBody(await response.text(), message, aliases, access, baseUrl, token, log);
  const responseHeaders = new Headers();
  const contentType = response.headers.get("content-type");
  const upstreamSession = response.headers.get("mcp-session-id");
  if (contentType) responseHeaders.set("Content-Type", contentType);
  if (upstreamSession) responseHeaders.set("Mcp-Session-Id", upstreamSession);
  return new Response(body || null, { status: response.status, headers: responseHeaders });
}
