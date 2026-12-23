# Структура проекта

```text
gigaedge/
├── src/
│   ├── shared/types.ts        # общие контракты API
│   ├── server/
│   │   ├── index.ts           # HTTP API, SSE, статика и entrypoint bun compile
│   │   ├── assistant.ts       # жизненный цикл SDK, stdout/stderr и метрики /proc
│   │   ├── config.ts          # защищённая конфигурация и current_room
│   │   ├── audio.ts           # ALSA discovery, asound.conf и аудиотесты
│   │   ├── ha.ts              # проверка HA REST API и MCP initialize
│   │   ├── standalone-mcp.ts  # локальный MCP-контекст для текстовой проверки без HA
│   │   ├── logs.ts            # ring buffer, ротация, redaction и подписчики
│   │   ├── static.ts          # безопасная раздача внешних web-ассетов
│   │   ├── http.ts            # JSON-валидация и Basic auth
│   │   └── process.ts         # запуск коротких процессов с timeout
│   └── web/
│       ├── App.tsx            # оболочка, навигация и загрузка состояния
│       ├── api.ts             # типизированный API-клиент
│       ├── styles.css         # адаптивная operational-тема
│       └── components/        # обзор, настройки, журнал и статус
├── public/favicon.svg      # внешний статический asset
├── scripts/build-multiarch.ts # Buildx: native --load, OCI или registry --push
├── Dockerfile              # SDK + models + per-arch AOT + minimal runtime
├── compose.yml             # запуск с /dev/snd и persistent /data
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

## Команды

- `bun install` — установить зависимости.
- `bun run typecheck` — строгая проверка TypeScript.
- `bun run build` — собрать интерфейс и standalone `dist/gigaedge-web`.
- `bun run dev` — запустить API в режиме разработки.
- `bun run dev:web` — запустить Vite на порту 5173 с proxy к API.
- `bun run multiarch` — собрать и загрузить native Docker image.
- `PLATFORMS=linux/amd64,linux/arm64 OCI=dist/gigaedge.oci bun run multiarch` — multi-arch OCI.
- `IMAGE=<registry/image:tag> PUSH=1 bun run multiarch` — собрать и опубликовать manifest.

Документация обновляется вместе с изменением структуры или команд.
