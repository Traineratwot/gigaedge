import { readBody } from "./http";

const contextUri = "homeassistant://assist/context-snapshot";
const context = `Live Context: An overview of the areas and the devices in this smart home:
- names: Виртуальный датчик
  domain: sensor
  state: '20'
  areas: Тестовая комната
  attributes:
    device_class: temperature
    unit_of_measurement: °C
`;
const tools = [{
  name: "homeassistant__GetLiveContext",
  description: "Current state of the virtual devices",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      area: { type: "string" },
      domain: { type: "array", items: { type: "string" } },
    },
  },
}];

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
      result = { tools };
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
          text: context,
        }],
      };
      break;
    case "tools/call": {
      const reading = params.name === "homeassistant__GetLiveContext";
      result = {
        content: [{
          type: "text",
          text: reading ? JSON.stringify({ result: context }) : "Home Assistant не подключён, команда не выполнена",
        }],
        isError: !reading,
      };
      break;
    }
    default:
      return Response.json({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: `Unknown method ${String(message.method)}` },
      });
  }
  return Response.json({ jsonrpc: "2.0", id: message.id, result });
}
