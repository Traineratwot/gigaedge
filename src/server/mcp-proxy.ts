import type { AssistantAlias, AssistantAliasKind } from "../shared/types";
import { haMcpUrl } from "./config";
import { readBody } from "./http";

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

function transformBody(body: string, message: Record<string, unknown>, aliases: AssistantAlias[]): string {
  if (!body || vocabulary(aliases) === "") return body;
  const transform = (json: string): string => {
    const payload = JSON.parse(json) as Record<string, unknown>;
    if (payload.result && typeof payload.result === "object" && !Array.isArray(payload.result)) {
      payload.result = transformResult(message, payload.result as Record<string, unknown>, aliases);
    }
    return JSON.stringify(payload);
  };
  if (body.trimStart().startsWith("{")) return transform(body);
  return body.split("\n").map((line) => line.startsWith("data:") ? `data: ${transform(line.slice(5).trim())}` : line).join("\n");
}

export async function proxyMcp(request: Request, baseUrl: string, token: string, aliases: AssistantAlias[]): Promise<Response> {
  const message = await readBody(request);
  const outgoing = prepareRequest(message, aliases);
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
  const body = transformBody(await response.text(), message, aliases);
  const responseHeaders = new Headers();
  const contentType = response.headers.get("content-type");
  const upstreamSession = response.headers.get("mcp-session-id");
  if (contentType) responseHeaders.set("Content-Type", contentType);
  if (upstreamSession) responseHeaders.set("Mcp-Session-Id", upstreamSession);
  return new Response(body || null, { status: response.status, headers: responseHeaders });
}
