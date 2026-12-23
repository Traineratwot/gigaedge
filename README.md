# GigaEdge Web

Локальный голосовой помощник для **Home Assistant** на базе [GigaEdge SDK](https://github.com/salute-developers/giga-edge-sdk) с русскоязычным веб-интерфейсом. Распознавание речи, LLM и синтез голоса выполняются на вашем устройстве, а управление умным домом проходит через защищённый MCP-proxy.

Проект объединяет SDK, модели, HTTP API и панель управления в один Docker-образ для Linux `amd64` и `arm64`.

## Возможности

- **Локальный голосовой контур** — активация фразой «Гига Ёж», распознавание команды, выполнение действия и голосовой ответ без облачного inference.
- **Управление Home Assistant через MCP** — устройства, комнаты, состояния и действия доступны в одном каталоге.
- **Доступ deny-by-default** — новые устройства скрыты от модели до явного разрешения; скрытые цели блокируются и при прямых MCP-вызовах.
- **Русские имена и синонимы** — локальные названия устройств, комнат и действий не меняют объекты в Home Assistant.
- **Проверка результата** — после включения или выключения света и выключателей фактическое состояние подтверждается через HA REST API.
- **ALSA и PipeWire** — обнаружение микрофонов и динамиков, тест записи и воспроизведения, поддержка общего аудиотракта рабочего стола.
- **Диагностика** — текстовые команды без микрофона, состояние процесса, RSS/CPU, журнал через SSE, фильтрация, скачивание и очистка логов.
- **Автономная проверка LLM** — текстовый запрос можно выполнить вообще без Home Assistant через встроенный MCP-контекст с виртуальным датчиком.
- **Воспроизводимая сборка** — закреплённые версии SDK и моделей, standalone-executable на Bun и multi-arch Docker Buildx.

## Интерфейс

### Обзор и состояние ассистента

![Обзор GigaEdge: состояние Home Assistant, модели и текстовая диагностика](docs/screenshots/overview.png)

### Каталог Home Assistant и разрешения LLM

![Каталог GigaEdge: устройства, комнаты, MCP-действия и доступ LLM](docs/screenshots/catalog.png)

## Требования

- Linux на `amd64` или `arm64`.
- Docker с Docker Compose.
- Аудиоустройства ALSA, доступные как `/dev/snd`, либо PipeWire на рабочем ПК.
- Home Assistant **2026.9 или новее** для управления умным домом.
- Bun **1.5+** только для разработки и сборки вне Docker.

Модели входят в Docker-образ. После загрузки образа внешние запросы нужны только к выбранному серверу Home Assistant.

## Быстрый запуск

### 1. Подготовьте Home Assistant

1. Добавьте интеграцию **Model Context Protocol Server**.
2. В настройках голосовых помощников откройте Assist нужные устройства через **Expose**. Используйте различимые русские названия устройств и зон.
3. Создайте долгоживущий токен: **Профиль → Безопасность → Долгоживущие токены**.

Устройства с Expose появятся в каталоге GigaEdge, но останутся скрыты от LLM до отдельного разрешения.

### 2. Запустите контейнер

```bash
git clone https://github.com/Traineratwot/gigaedge.git
cd gigaedge
docker compose up --build -d
```

Откройте [http://localhost:8080](http://localhost:8080). При запуске на другом устройстве используйте `http://<адрес-устройства>:8080`.

Для Basic-аутентификации задайте пароль перед запуском:

```bash
export GIGAEDGE_WEB_PASSWORD='ваш-пароль'
docker compose up --build -d
```

Логин — `admin`. Порт и имя контейнера можно изменить переменными `WEB_PORT` и `CONTAINER_NAME`, имя образа — `IMAGE`, параллелизм сборки — `BUILD_JOBS`.

### 3. Настройте помощника

1. На вкладке **Настройки** укажите адрес Home Assistant и долгоживущий токен.
2. Проверьте REST API и MCP-подключение.
3. Выберите микрофон, динамик и комнату ассистента, затем сохраните настройки.
4. На вкладке **Дом и MCP** разрешите модели нужные устройства или комнаты и при необходимости задайте синонимы.
5. На вкладке **Обзор** запустите ассистента.

Настройки и ротируемые журналы сохраняются в volume `gigaedge-data`. Конфигурация в `/data/config.json` создаётся с правами `0600`.

### Альтернатива: docker run

```bash
docker build -t gigaedge:latest .
docker run -d \
  --name gigaedge \
  --restart unless-stopped \
  -p 8080:8080 \
  -v gigaedge-data:/data \
  --device /dev/snd \
  --group-add audio \
  -e GIGAEDGE_WEB_PASSWORD='ваш-пароль' \
  gigaedge:latest
```

Если Home Assistant работает на `localhost` того же Linux-хоста, используйте `--network host` вместо проброса порта:

```bash
docker run -d \
  --name gigaedge \
  --network host \
  --restart unless-stopped \
  -v gigaedge-data:/data \
  --device /dev/snd \
  --group-add audio \
  gigaedge:latest
```

## Проверка модели без Home Assistant

Адрес и токен HA для текстовой проверки не нужны. Оставьте токен пустым и отправьте команду на вкладке **Обзор**.

SDK использует встроенный автономный MCP-контекст с виртуальным датчиком только для чтения. Реальные устройства в этом режиме не запрашиваются и не изменяются.

## Звук через PipeWire

Если PipeWire уже занимает выбранное `hw:N,M`, прямой ALSA-тест может вернуть `Device or resource busy`. Подключите сокет рабочего стола через дополнительный Compose-файл:

```bash
PIPEWIRE_SOCKET="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/pipewire-0" \
  docker compose -f compose.yml -f compose.desktop.yml up --build -d
```

В настройках микрофона и динамика выберите **Системный звук · PipeWire**. Будут использованы устройства по умолчанию операционной системы, без исключительного захвата `hw:N,M`.

Для ручного `docker run` добавьте:

```bash
-e XDG_RUNTIME_DIR=/run/host-user \
-v "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/pipewire-0:/run/host-user/pipewire-0:ro"
```

Остановите ассистента перед аудиотестом: один микрофон не может использоваться двумя процессами одновременно.

## Каталог устройств и MCP

Вкладка **Дом и MCP** объединяет `tools/list`, `homeassistant__GetLiveContext` и `/api/states`. Для объектов, открытых через Expose, отображаются:

- исходное и локальное имя, entity ID, домен и комната;
- актуальное состояние и атрибуты;
- подходящие MCP-действия, описания и JSON-схемы аргументов;
- разрешение доступа для LLM и до 12 синонимов;
- исходный Live Context.

Доступ работает по принципу **deny-by-default**. Комнатный переключатель разрешает или скрывает все текущие устройства комнаты; вновь появившиеся устройства остаются скрыты. MCP-proxy удаляет скрытые объекты из Live Context и локального словаря, отклоняет прямые вызовы скрытых целей и широкие `HassTurnOn`/`HassTurnOff` без явной цели.

Локальные имена подставляются в контекст модели, аргументы `name` и `area` переводятся обратно в имена Home Assistant, а ответы действий локализуются для SDK. Изменения применяются к следующим MCP-запросам без перезапуска ассистента.

После `HassTurnOn`/`HassTurnOff` для выключателей и светильников proxy до 5 секунд проверяет фактическое состояние затронутых entity ID через HA REST API. SDK получает `action_done` только после подтверждения нужного состояния.

## Разработка

### Локально

```bash
bun install
bun run typecheck
bun run build
GIGAEDGE_PORT=8080 ./dist/gigaedge-web
```

Для запуска вне Docker задайте `GIGAEDGE_DEMO_BIN` и `GIGAEDGE_MODEL_DIR`, если SDK и модели не лежат рядом с `dist/gigaedge-web`. `GIGAEDGE_PUBLIC_DIR` переопределяет каталог статики, `GIGAEDGE_DATA_DIR` — каталог данных.

Для отдельного запуска API и Vite HMR:

```bash
bun run dev
bun run dev:web
```

Vite открывает порт `5173` и проксирует `/api` на `8080`.

### Development Compose

```bash
docker compose -f compose.dev.yml up --build -d
```

Интерфейс доступен на [http://localhost:5173](http://localhost:5173), healthcheck API — на `http://localhost:5173/api/health`. Backend, SDK и модели остаются в контейнере; Vite монтирует frontend-исходники и поддерживает HMR.

После изменений `src/server` или `src/shared` повторите запуск с `--build`. Для только frontend-изменений пересборка SDK-образа не нужна.

Для PipeWire на рабочем ПК добавьте desktop override:

```bash
PIPEWIRE_SOCKET="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/pipewire-0" \
  docker compose -f compose.dev.yml -f compose.desktop.yml up -d
```

Остановка окружения:

```bash
docker compose -f compose.dev.yml -f compose.desktop.yml down
```

## Multi-arch сборка

Поддерживаются официальные Linux-цели GigaEdge SDK: `linux/amd64` и `linux/arm64`. AOT-компиляция `bun compile` выполняется внутри Docker target каждой архитектуры.

Локальный native-образ:

```bash
bun run multiarch
```

Multi-arch OCI-архив:

```bash
PLATFORMS=linux/amd64,linux/arm64 OCI=dist/gigaedge.oci bun run multiarch
```

Публикация manifest в container registry:

```bash
IMAGE=registry.example.com/gigaedge:latest \
PLATFORMS=linux/amd64,linux/arm64 \
PUSH=1 bun run multiarch
```

Для сборки чужой архитектуры Buildx должен иметь QEMU/binfmt или native builder.

## Диагностика

- **Обзор** — запуск, остановка и перезапуск SDK, состояние HA, RSS/CPU, текстовые команды и последний диалог.
- **Настройки** — проверка HA REST API и MCP, обнаружение и тестирование аудиоустройств.
- **Дом и MCP** — каталог, разрешения LLM, локальные имена, синонимы, схемы параметров и сырой контекст.
- **Журнал** — stdout/stderr через SSE, нечёткий поиск, скачивание и очистка `/data/logs/assistant.log`.
- **Healthcheck** — `GET /api/health`.

## Структура проекта

```text
src/
├── server/       # HTTP API, жизненный цикл SDK, HA, MCP-proxy, ALSA и журналы
├── shared/       # общие контракты API
└── web/          # React-интерфейс и компоненты панели
public/           # статические assets
scripts/          # multi-arch сборка
docs/screenshots/ # изображения для документации
Dockerfile        # SDK, модели, AOT и минимальный runtime
compose.yml       # основной запуск
compose.dev.yml   # разработка с Vite HMR
```

Сторонние компоненты и их лицензии перечислены в [CREDITS.md](CREDITS.md). История изменений — в [CHANGELOG.md](CHANGELOG.md).
