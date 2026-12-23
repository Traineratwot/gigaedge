import { basename, dirname, join, resolve } from "node:path";
import type { AudioKind, ConfigUpdate } from "../shared/types";
import { AssistantManager } from "./assistant";
import { AudioService } from "./audio";
import { ConfigStore, validateAudioDevice } from "./config";
import { fetchMcpCatalog, testHomeAssistant } from "./ha";
import { authorized, authorizedBearer, booleanField, HttpError, readBody, stringField, unauthorized } from "./http";
import { LogStore } from "./logs";
import { errorMessage } from "./process";
import { proxyMcp } from "./mcp-proxy";
import { serveStatic } from "./static";
import { handleStandaloneMcp } from "./standalone-mcp";

if (process.argv.includes("--healthcheck")) {
  const healthPort = Number(process.env.GIGAEDGE_PORT ?? 8080);
  const response = await fetch(`http://127.0.0.1:${healthPort}/api/health`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error(`Healthcheck returned HTTP ${response.status}`);
  console.log(await response.text());
  process.exit(0);
}

const port = Number(process.env.GIGAEDGE_PORT ?? 8080);
const dataDir = resolve(process.env.GIGAEDGE_DATA_DIR ?? join(process.cwd(), "data"));
const executableDir = dirname(process.execPath);
const runningWithBun = basename(process.execPath).startsWith("bun");
const publicDir = resolve(
  process.env.GIGAEDGE_PUBLIC_DIR ?? (runningWithBun ? join(process.cwd(), "dist", "public") : join(executableDir, "public")),
);
const demoPath = resolve(process.env.GIGAEDGE_DEMO_BIN ?? join(executableDir, "offline_assistant_demo"));
const modelDir = resolve(process.env.GIGAEDGE_MODEL_DIR ?? join(executableDir, "model"));
const webPassword = process.env.GIGAEDGE_WEB_PASSWORD ?? "";

const config = new ConfigStore(dataDir);
const logs = new LogStore(dataDir);
await config.init();
await logs.init();
logs.addSecret(config.get().token);
const audio = new AudioService(dataDir);
await audio.writeConfig(config.get());
const assistant = new AssistantManager({
  demoPath,
  modelDir,
  standaloneMcpUrl: `http://127.0.0.1:${port}/api/standalone/mcp`,
  sdkMcpUrl: `http://127.0.0.1:${port}/api/sdk/mcp`,
  config,
  audio,
  logs,
});

function eventStream(): Response {
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("retry: 2000\n\n"));
      unsubscribe = logs.subscribe((entry) => {
        controller.enqueue(encoder.encode(`event: log\ndata: ${JSON.stringify(entry)}\n\n`));
      });
      heartbeat = setInterval(() => controller.enqueue(encoder.encode(": heartbeat\n\n")), 20_000);
    },
    cancel() {
      unsubscribe?.();
      if (heartbeat) clearInterval(heartbeat);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

async function handleApi(request: Request, pathname: string): Promise<Response> {
  const method = request.method;
  if (pathname === "/api/health" && method === "GET") {
    return Response.json({ status: "ok", assistant: (await assistant.status()).state });
  }
  if (pathname === "/api/standalone/mcp" && method === "POST") return handleStandaloneMcp(request);
  if (pathname === "/api/sdk/mcp" && method === "POST") {
    const saved = config.get();
    if (!authorizedBearer(request, saved.token)) return Response.json({ error: "Некорректный токен SDK" }, { status: 401 });
    return proxyMcp(
      request,
      saved.haUrl,
      saved.token,
      saved.aliases,
      saved.haAccess,
      (level, message) => logs.add(level, "mcp", message),
      () => assistant.currentCommand,
    );
  }
  if (!authorized(request, webPassword)) return unauthorized();
  if (pathname === "/api/events" && method === "GET") return eventStream();

  if (pathname === "/api/config" && method === "GET") return Response.json(config.public());
  if (pathname === "/api/config" && method === "PUT") {
    const body = await readBody(request);
    const update: ConfigUpdate = {};
    const haUrl = stringField(body, "haUrl");
    const token = stringField(body, "token");
    const currentRoom = stringField(body, "currentRoom");
    const playbackDevice = stringField(body, "playbackDevice");
    const captureDevice = stringField(body, "captureDevice");
    const autoStart = booleanField(body, "autoStart");
    if (haUrl !== undefined) update.haUrl = haUrl;
    if (token !== undefined) update.token = token;
    if (currentRoom !== undefined) update.currentRoom = currentRoom;
    if (playbackDevice !== undefined) update.playbackDevice = playbackDevice;
    if (captureDevice !== undefined) update.captureDevice = captureDevice;
    if (autoStart !== undefined) update.autoStart = autoStart;
    const shouldRestart = assistant.isActive;
    if (shouldRestart) await assistant.stop();
    const result = await config.update(update);
    logs.addSecret(config.get().token);
    await audio.writeConfig(config.get());
    if (config.get().token) await config.applyModelConfig(modelDir).catch((error: unknown) => {
      logs.add("warn", "server", `Комната будет применена при запуске: ${errorMessage(error)}`);
    });
    if (shouldRestart) await assistant.start();
    logs.add("info", "server", "Конфигурация сохранена");
    return Response.json(result);
  }

  if (pathname === "/api/ha/test" && method === "POST") {
    const body = await readBody(request, true);
    const saved = config.get();
    const result = await testHomeAssistant(stringField(body, "haUrl") ?? saved.haUrl, stringField(body, "token") || saved.token);
    return Response.json(result);
  }

  if (pathname === "/api/ha/catalog" && method === "GET") {
    const saved = config.get();
    return Response.json(await fetchMcpCatalog(saved.haUrl, saved.token, saved.aliases, saved.haAccess));
  }
  if (pathname === "/api/ha/access" && method === "PUT") {
    const body = await readBody(request);
    const access = await config.updateHaAccess(body.access);
    logs.add("info", "server", `Доступ LLM сохранён: устройств ${access.devices.length}, комнат ${access.areas.length}`);
    return Response.json({ ok: true, access });
  }
  if (pathname === "/api/ha/aliases" && method === "PUT") {
    const body = await readBody(request);
    await config.updateAliases(body.aliases);
    const aliases = config.get().aliases;
    logs.add("info", "server", `Словарь ассистента сохранён: ${aliases.length} записей`);
    return Response.json({ ok: true, aliases });
  }

  if (pathname === "/api/audio/devices" && method === "GET") return Response.json(await audio.listDevices());
  if (pathname === "/api/audio/test" && method === "POST") {
    if (assistant.isActive) throw new HttpError(409, "Остановите ассистента перед проверкой звука");
    const body = await readBody(request);
    const kind = stringField(body, "kind", true);
    if (kind !== "playback" && kind !== "capture") throw new HttpError(400, "Неизвестный тип аудиотеста");
    const device = validateAudioDevice(stringField(body, "device", true) ?? "", "Аудиоустройство");
    const saved = config.get();
    const playback = validateAudioDevice(stringField(body, "playbackDevice") ?? saved.playbackDevice, "Устройство вывода");
    if (!device || !playback) throw new HttpError(400, "Выберите аудиоустройства");
    const message = await audio.test(kind as AudioKind, device, playback);
    return Response.json({ ok: true, message });
  }

  if (pathname === "/api/assistant/status" && method === "GET") return Response.json(await assistant.status());
  if (pathname === "/api/assistant/start" && method === "POST") {
    await assistant.start();
    return Response.json(await assistant.status());
  }
  if (pathname === "/api/assistant/stop" && method === "POST") {
    await assistant.stop();
    return Response.json(await assistant.status());
  }
  if (pathname === "/api/assistant/restart" && method === "POST") {
    await assistant.restart();
    return Response.json(await assistant.status());
  }
  if (pathname === "/api/assistant/text" && method === "POST") {
    const body = await readBody(request);
    const command = stringField(body, "command", true) ?? "";
    return Response.json(await assistant.runText(command));
  }

  if (pathname === "/api/logs" && method === "GET") {
    const limit = Number(new URL(request.url).searchParams.get("limit") ?? 500);
    return Response.json(logs.list(Number.isFinite(limit) ? limit : 500));
  }
  if (pathname === "/api/logs" && method === "DELETE") {
    await logs.clear();
    return Response.json({ ok: true });
  }
  if (pathname === "/api/logs/download" && method === "GET") {
    return new Response(await logs.download(), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="gigaedge-${new Date().toISOString().slice(0, 10)}.log"`,
      },
    });
  }
  throw new HttpError(404, "API endpoint не найден");
}

const server = Bun.serve({
  port,
  hostname: "0.0.0.0",
  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    try {
      if (pathname.startsWith("/api/")) return await handleApi(request, pathname);
      if (!authorized(request, webPassword)) return unauthorized();
      if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "Метод не поддерживается");
      return await serveStatic(publicDir, pathname);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = errorMessage(error);
      if (status === 500) logs.add("error", "server", message);
      return Response.json({ error: message }, { status });
    }
  },
});

if (config.get().autoStart && config.configured()) {
  void assistant.start().catch((error: unknown) => logs.add("error", "server", `Автозапуск: ${errorMessage(error)}`));
}

async function shutdown(): Promise<void> {
  await assistant.stop();
  server.stop();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
logs.add("info", "server", `Веб-интерфейс запущен на порту ${port}`);
