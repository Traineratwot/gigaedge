# GigaEdge Web

Локальный голосовой помощник [GigaEdge SDK](https://github.com/salute-developers/giga-edge-sdk) для Home Assistant с веб-настройкой ALSA, журналами и мониторингом. Модели уже включены в Docker-образ: после его загрузки внешние сетевые запросы выполняются только к выбранному Home Assistant.

## Подготовка Home Assistant

1. Обновите Home Assistant до версии 2026.9 или новее.
2. Добавьте интеграцию **Model Context Protocol Server**.
3. В настройках голосовых помощников откройте Assist нужные устройства (**Expose**). Используйте различимые русские названия устройств и зон.
4. Создайте долгоживущий токен: профиль → Безопасность → Долгоживущие токены.

## Запуск Docker

```bash
docker build -t gigaedge:latest .
docker run -d \
  --name gigaedge \
  --restart unless-stopped \
  -p 8080:8080 \
  -v gigaedge-data:/data \
  --device /dev/snd \
  --group-add audio \
  gigaedge:latest
```

Откройте `http://<адрес-устройства>:8080`, введите адрес HA и токен, проверьте MCP-подключение, выберите микрофон и динамик, сохраните настройки и запустите ассистента.

Для защиты веб-интерфейса Basic-логином `admin` добавьте `-e GIGAEDGE_WEB_PASSWORD='пароль'` при запуске. Настройки и журналы сохраняются в volume `gigaedge-data`.

Альтернатива с Compose (`compose.yml`):

```bash
docker compose -f compose.yml up --build -d
```

Переменные Compose: `WEB_PORT` задаёт внешний порт, `BUILD_JOBS` — параллелизм сборки, `IMAGE` — имя образа, `CONTAINER_NAME` — имя контейнера, `GIGAEDGE_WEB_PASSWORD` — необязательный пароль Basic auth.

Если HA работает на `localhost` самого Linux-хоста, используйте host network вместо проброса порта:

```bash
docker run -d --name gigaedge --network host --restart unless-stopped \
  -v gigaedge-data:/data --device /dev/snd --group-add audio gigaedge:latest
```

В контейнере:

- `/opt/gigaedge/gigaedge-web` — единственный standalone web/API executable;
- `/opt/gigaedge/public` — HTML, JS, CSS, шрифты и остальные внешние assets;
- `/opt/gigaedge/offline_assistant_demo` — штатный SDK-бинарник;
- `/opt/gigaedge/model` — закреплённые модели;
- `/data` — конфигурация с правами `0600`, ALSA config и ротируемые журналы.

Bun, Node.js, исходники и `node_modules` в runtime-образ не входят.

## Архитектуры и multi-arch

Поддерживаются обе официальные Linux-цели GigaEdge SDK: `linux/amd64` и `linux/arm64`. AOT `bun compile` выполняется внутри Docker target каждой архитектуры.

Локальный native-образ:

```bash
bun run multiarch
```

Multi-arch OCI-архив без registry:

```bash
PLATFORMS=linux/amd64,linux/arm64 OCI=dist/gigaedge.oci bun run multiarch
```

Публикация manifest в ваш registry:

```bash
IMAGE=registry.example.com/gigaedge:latest PLATFORMS=linux/amd64,linux/arm64 PUSH=1 bun run multiarch
```

Также доступен `docker buildx bake --push` с переменной `IMAGE`. Для чужой архитектуры Buildx должен иметь QEMU/binfmt или native builder.

## Разработка

Требуется Bun 1.5+.

```bash
bun install
bun run typecheck
bun run build
GIGAEDGE_PORT=8080 ./dist/gigaedge-web
```

Для локального запуска вне Docker задайте `GIGAEDGE_DEMO_BIN` и `GIGAEDGE_MODEL_DIR`, если они не лежат рядом с `dist/gigaedge-web`. Переменная `GIGAEDGE_PUBLIC_DIR` переопределяет каталог статики, `GIGAEDGE_DATA_DIR` — каталог данных.

Во время разработки интерфейса:

```bash
bun run dev
bun run dev:web
```

Vite открывает порт 5173 и проксирует `/api` на 8080.

## Диагностика

- Вкладка **Обзор** показывает состояние процесса, HA, RSS/CPU и выполняет текстовую команду через `--text --mute`.
- Вкладка **Настройки** проверяет HA REST API и MCP, получает устройства через `aplay -l`/`arecord -l` и тестирует звук. Остановите ассистента перед аудиотестом.
- Вкладка **Журнал** получает stdout/stderr через SSE, фильтрует, скачивает и очищает `/data/logs/assistant.log`.
- Healthcheck: `GET /api/health`.

Сторонние компоненты и лицензии перечислены в `CREDITS.md`.
