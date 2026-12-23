import type { AssistantAlias, AssistantAliasKind, LogLevel } from "../shared/types";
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

function vocabulary(aliases: AssistantAlias[]): string {
  const labels: Record<AssistantAliasKind, string> = { device: "Устройство", room: "Комната", action: "Действие" };
  const lines = aliases.filter((alias) => alias.name !== alias.target || alias.aliases.length > 0).map((alias) => {
    const synonyms = alias.aliases.length > 0 ? `; синонимы: ${alias.aliases.join(", ")}` : "";
    return `- ${labels[alias.kind]} "${alias.target}": имя для ассистента "${alias.name}"${synonyms}`;
  });
  if (lines.length === 0) return "";
  return `\n\nЛокальный словарь GigaEdge. Понимай эти имена и синонимы как указанные объекты Home Assistant; при MCP-вызовах допустимо использовать любое из них:\n${lines.join("\n")}`;
}

function appendVocabulary(text: string, aliases: AssistantAlias[]): string {
  const suffix = vocabulary(aliases);
  if (!suffix) return text;
  try {
    const parsed: unknown = JSON.parse(text);
    const result = object(parsed).result;
    if (typeof result === "string") return JSON.stringify({ ...object(parsed), result: `${result}${suffix}` });
  } catch {
    return `${text}${suffix}`;
  }
  return `${text}${suffix}`;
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

function transformResult(message: Record<string, unknown>, result: Record<string, unknown>, aliases: AssistantAlias[]): Record<string, unknown> {
  if (message.method === "tools/list" && Array.isArray(result.tools)) {
    return {
      ...result,
      tools: result.tools.map((value) => {
        const tool = object(value);
        const alias = aliases.find((item) => item.kind === "action" && item.target === tool.name);
        if (!alias) return value;
        const description = typeof tool.description === "string" ? tool.description : "";
        return { ...tool, description: `${description}${vocabulary([alias])}` };
      }),
    };
  }
  if (message.method === "resources/read" && Array.isArray(result.contents)) {
    return {
      ...result,
      contents: result.contents.map((value) => {
        const content = object(value);
        return typeof content.text === "string" ? { ...content, text: appendVocabulary(content.text, aliases) } : value;
      }),
    };
  }
  const params = object(message.params);
  if (message.method === "tools/call" && typeof params.name === "string" && params.name.endsWith("GetLiveContext") && Array.isArray(result.content)) {
    return {
      ...result,
      content: result.content.map((value) => {
        const content = object(value);
        return typeof content.text === "string" ? { ...content, text: appendVocabulary(content.text, aliases) } : value;
      }),
    };
  }
  return result;
}

async function transformBody(
  body: string,
  message: Record<string, unknown>,
  aliases: AssistantAlias[],
  baseUrl: string,
  token: string,
  log: ProxyLogger,
): Promise<string> {
  if (!body) return body;
  const transform = async (json: string): Promise<string> => {
    const payload = JSON.parse(json) as Record<string, unknown>;
    if (payload.result && typeof payload.result === "object" && !Array.isArray(payload.result)) {
      let result = transformResult(message, payload.result as Record<string, unknown>, aliases);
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
  log: ProxyLogger = () => {},
): Promise<Response> {
  const message = await readBody(request);
  const outgoing = prepareRequest(message, aliases);
  if (powerAction(message)) {
    const params = object(outgoing.params);
    log("info", `Вызов ${String(params.name)}: ${JSON.stringify(object(params.arguments))}`);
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
  const body = await transformBody(await response.text(), message, aliases, baseUrl, token, log);
  const responseHeaders = new Headers();
  const contentType = response.headers.get("content-type");
  const upstreamSession = response.headers.get("mcp-session-id");
  if (contentType) responseHeaders.set("Content-Type", contentType);
  if (upstreamSession) responseHeaders.set("Mcp-Session-Id", upstreamSession);
  return new Response(body || null, { status: response.status, headers: responseHeaders });
}
