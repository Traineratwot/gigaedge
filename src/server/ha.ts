import { haApiUrl, haMcpUrl } from "./config";
import type { HaTestResult } from "../shared/types";

function parseMcpResponse(body: string): void {
  const json = body.trimStart().startsWith("{")
    ? body
    : body.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim();
  if (!json) throw new Error("MCP Server вернул пустой ответ");
  const payload = JSON.parse(json) as { error?: { message?: string }; result?: unknown };
  if (payload.error) throw new Error(payload.error.message ?? "MCP Server отклонил запрос");
  if (!payload.result) throw new Error("MCP Server не подтвердил инициализацию");
}

export async function testHomeAssistant(baseUrl: string, token: string): Promise<HaTestResult> {
  if (!token) throw new Error("Введите долгоживущий токен Home Assistant");
  const headers = { Authorization: `Bearer ${token}` };
  const apiResponse = await fetch(haApiUrl(baseUrl), {
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  if (apiResponse.status === 401 || apiResponse.status === 403) {
    throw new Error("Home Assistant отклонил токен");
  }
  if (!apiResponse.ok) {
    throw new Error(`Home Assistant API вернул HTTP ${apiResponse.status}`);
  }

  const mcpResponse = await fetch(haMcpUrl(baseUrl), {
    method: "POST",
    headers: {
      ...headers,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "gigaedge-web", version: "0.1.0" },
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (mcpResponse.status === 404) {
    throw new Error("MCP endpoint не найден. Добавьте интеграцию Model Context Protocol Server в HA");
  }
  if (!mcpResponse.ok) throw new Error(`MCP Server вернул HTTP ${mcpResponse.status}`);
  parseMcpResponse(await mcpResponse.text());
  return { ok: true, message: "Home Assistant и MCP Server доступны" };
}
