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
│   │   ├── logs.ts            # ring buffer, ротация, redaction и подписчики
│   │   ├── static.ts          # безопасная раздача внешних web-ассетов
│   │   ├── http.ts            # JSON-валидация и Basic auth
│   │   └── process.ts         # запуск коротких процессов с timeout
│   └── web/                   # React + PrimeReact интерфейс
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

Документация обновляется вместе с изменением структуры или команд.
