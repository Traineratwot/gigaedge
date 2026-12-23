# Структура проекта

```text
gigaedge/
├── src/
│   ├── server/index.ts   # вход API/web-сервера и точка bun compile
│   └── web/              # React + PrimeReact интерфейс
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
