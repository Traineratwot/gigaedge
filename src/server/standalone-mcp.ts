import { readBody } from "./http";

const contextUri = "gigaedge://standalone/context";

export async function handleStandaloneMcp(request: Request): Promise<Response> {
  const message = await readBody(request);
  if (message.id === undefined) return new Response(null, { status: 202 });
  if (typeof message.id !== "string" && typeof message.id !== "number") {
    return Response.json({ error: "Некорректный идентификатор JSON-RPC" }, { status: 400 });
  }

  const params = message.params && typeof message.params === "object" && !Array.isArray(message.params)
    ? message.params as Record<string, unknown>
    : {};
  let result: Record<string, unknown>;
  switch (message.method) {
    case "initialize":
      result = {
        protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "gigaedge-standalone", version: "1" },
      };
      break;
    case "ping":
      result = {};
      break;
    case "tools/list":
      result = { tools: [] };
      break;
    case "resources/list":
      result = { resources: [{ uri: contextUri, name: "Автономный контекст", mimeType: "text/plain" }] };
      break;
    case "resources/templates/list":
      result = { resourceTemplates: [] };
      break;
    case "resources/read":
      result = {
        contents: [{
          uri: contextUri,
          mimeType: "text/plain",
          text: "Home Assistant не подключён. Доступных устройств и сценариев нет.",
        }],
      };
      break;
    case "tools/call":
      result = {
        content: [{ type: "text", text: "Home Assistant не подключён, команда не выполнена" }],
        isError: true,
      };
      break;
    default:
      return Response.json({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: `Unknown method ${String(message.method)}` },
      });
  }
  return Response.json({ jsonrpc: "2.0", id: message.id, result });
}
