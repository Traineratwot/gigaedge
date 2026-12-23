# GigaEdge Web

Локальный голосовой помощник [GigaEdge SDK](https://github.com/salute-developers/giga-edge-sdk) для Home Assistant с веб-настройкой аудио, журналами и мониторингом.

## Требования

- Home Assistant 2026.9 или новее.
- Включённая интеграция **Model Context Protocol Server**.
- Устройства, открытые помощнику Assist, с различимыми русскими названиями и зонами.
- Долгоживущий токен Home Assistant.
- Для голосового режима — ALSA-совместимые микрофон и динамик.

## Разработка

Требуется Bun 1.5+.

```bash
bun install
bun run typecheck
bun run build
```

Команды запуска Docker и готового standalone-бинарника будут добавлены вместе с соответствующими файлами сборки.
