# Структура проекта

```text
gigaedge/
├── src/
│   ├── shared/types.ts        # общие контракты API
│   ├── server/
│   │   ├── index.ts           # HTTP API, SSE, статика и entrypoint bun compile
│   │   ├── assistant.ts       # жизненный цикл SDK, текущая команда, stdout/stderr и метрики /proc
│   │   ├── config.ts          # защищённая конфигурация, current_room и словарь синонимов
│   │   ├── audio.ts           # ALSA discovery, asound.conf и аудиотесты
│   │   ├── ha.ts              # HA REST/MCP client, каталог Live Context и проверка состояний
│   │   ├── mcp-proxy.ts       # MCP-proxy SDK, локальные имена, фильтрация целей и подтверждение состояний
│   │   ├── standalone-mcp.ts  # локальный MCP-контекст для текстовой проверки без HA
│   │   ├── satellite-*.ts     # реестр нод, WSS, RTP/Opus, сессии и маршрутизация ответов
│   │   ├── media-worker.ts    # отдельные spotter-процессы и пул долгоживущих LLM workers
│   │   ├── media.ts           # WAV/MP3 media URL → PCM 24 кГц через FFmpeg
│   │   ├── logs.ts            # ring buffer, ротация, redaction и подписчики
│   │   ├── static.ts          # безопасная раздача внешних web-ассетов
│   │   ├── http.ts            # JSON-валидация, Basic auth и Bearer auth для MCP-proxy
│   │   └── process.ts         # запуск коротких процессов с timeout
│   ├── native/
│   │   ├── media_adapter.cpp  # публичный SDK Runtime: внешний PCM, spotter, ASR/MCP и TTS framing
│   │   └── tts_tool.cpp       # standalone TTS Runtime для диагностики и тестовых векторов
│   └── web/
│       ├── App.tsx            # оболочка, навигация и загрузка состояния
│       ├── api.ts             # типизированный API-клиент
│       ├── styles.css         # адаптивная operational-тема
│       └── components/        # обзор, настройки, каталог HA/MCP, журнал и статус
├── public/favicon.svg      # внешний статический asset
├── custom_components/gigaedge/ # нативная интеграция нод с Home Assistant
├── docs/
│   ├── satellite-audio-plan.md # архитектура и этапы распределённых голосовых нод
│   ├── satellite-protocol.md   # нормативный протокол v1 для независимых клиентов
│   └── screenshots/       # снимки интерфейса для README
├── scripts/build-multiarch.ts # Buildx: native --load, OCI или registry --push
├── Dockerfile              # SDK + models + per-arch AOT + minimal runtime
├── compose.yml             # запуск с /dev/snd и persistent /data
├── compose.dev.yml         # Vite HMR с mounted web-исходниками и backend в контейнере
├── compose.desktop.yml     # проброс сокета PipeWire рабочего стола
├── docker-bake.hcl         # linux/amd64 и linux/arm64 manifest
├── CREDITS.md              # сторонние компоненты и лицензии
├── index.html            # HTML entrypoint Vite
├── package.json          # зависимости и команды Bun
├── tsconfig.json         # строгий TypeScript
├── vite.config.ts        # сборка интерфейса в dist/public
├── step.md               # крупные инженерные решения и грабли
└── CHANGELOG.md          # история пользовательских изменений
```

Клиенты находятся в независимых репозиториях `gigaedge-satellite-rpi` (Python/GStreamer/systemd) и `gigaedge-satellite-esp32` (ESP-IDF). Их исходники не копируются в основной репозиторий; совместимость определяется `docs/satellite-protocol.md`.

## Команды

- `bun install` — установить зависимости.
- `bun run typecheck` — строгая проверка TypeScript.
- `bun run build` — собрать интерфейс и standalone `dist/gigaedge-web`.
- `bun run dev` — запустить API в режиме разработки.
- `bun run dev:web` — запустить Vite на порту 5173 с proxy к API.
- `docker compose -f compose.dev.yml up` — backend в готовом образе и Vite HMR с mounted web-исходниками.
- `bun run multiarch` — собрать и загрузить native Docker image.
- `PLATFORMS=linux/amd64,linux/arm64 OCI=dist/gigaedge.oci bun run multiarch` — multi-arch OCI.
- `IMAGE=<registry/image:tag> PUSH=1 bun run multiarch` — собрать и опубликовать manifest.

## Проверка работы

Для проверки работы проекта используй development Compose:

```bash
docker compose -f compose.dev.yml up -d
```

Проверь UI на `http://localhost:5173` и API через `http://localhost:5173/api/health`. Frontend открывается через Vite HMR и использует примонтированные исходники; backend, SDK и модели остаются в контейнере. При изменениях только web-части не пересобирай SDK-образ.

На рабочем ПК с PipeWire запускай development Compose вместе с desktop override, иначе аудиотест `pipewire` завершится ошибкой `Host is down`:

```bash
PIPEWIRE_SOCKET="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/pipewire-0" \
  docker compose -f compose.dev.yml -f compose.desktop.yml up -d
```

Для остановки такого окружения используй те же `-f` с командой `down`.

После проверки останови окружение:

```bash
docker compose -f compose.dev.yml down
```

Документация обновляется вместе с изменением структуры или команд.
