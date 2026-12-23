# GigaEdge Web

Локальный голосовой помощник [GigaEdge SDK](https://github.com/salute-developers/giga-edge-sdk) для Home Assistant с веб-настройкой ALSA, каталогом устройств и MCP-действий, словарём синонимов, журналами и мониторингом. Модели уже включены в Docker-образ: после его загрузки внешние сетевые запросы выполняются только к выбранному Home Assistant.

## Подготовка Home Assistant

1. Обновите Home Assistant до версии 2026.9 или новее.
2. Добавьте интеграцию **Model Context Protocol Server**.
3. В настройках голосовых помощников откройте Assist нужные устройства (**Expose**). Они попадут в каталог GigaEdge, но останутся скрыты от LLM до отдельного разрешения в веб-интерфейсе. Используйте различимые русские названия устройств и зон.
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

Откройте `http://<адрес-устройства>:8080`, введите адрес HA и токен, проверьте MCP-подключение, выберите микрофон и динамик, сохраните настройки. На вкладке **Дом и MCP** разрешите модели нужные устройства или комнаты и запустите ассистента.

Для проверки только модели адрес и токен HA не нужны: оставьте токен пустым и выполните текстовую команду на вкладке **Обзор**. SDK использует встроенный автономный MCP-контекст с виртуальным датчиком; реальные устройства не запрашиваются и не изменяются.

Для защиты веб-интерфейса Basic-логином `admin` добавьте `-e GIGAEDGE_WEB_PASSWORD='пароль'` при запуске. Настройки и журналы сохраняются в volume `gigaedge-data`.

Альтернатива с Compose (`compose.yml`):

```bash
docker compose -f compose.yml up --build -d
```

Переменные Compose: `WEB_PORT` задаёт внешний порт, `BUILD_JOBS` — параллелизм сборки, `IMAGE` — имя образа, `CONTAINER_NAME` — имя контейнера, `GIGAEDGE_WEB_PASSWORD` — необязательный пароль Basic auth.

### Звук через PipeWire на рабочем ПК

Если PipeWire занимает выбранное `hw:N,M`, прямой ALSA-тест возвращает `Device or resource busy`. Соберите образ с уже включённым плагином `pipewire-alsa` и подключите сокет рабочего стола через дополнительный Compose-файл:

```bash
PIPEWIRE_SOCKET="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/pipewire-0" \
  docker compose -f compose.yml -f compose.desktop.yml up --build -d
```

В настройках микрофона и динамика выберите **Системный звук · PipeWire**. Будут использованы устройства по умолчанию операционной системы, без исключительного захвата `hw:N,M`.

Для ручного `docker run` добавьте к основной команде:

```bash
-e XDG_RUNTIME_DIR=/run/host-user \
-v "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/pipewire-0:/run/host-user/pipewire-0:ro"
```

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

### Локальная разработка в Docker

```bash
docker compose -f compose.dev.yml up --build
```

Откройте `http://localhost:5173`. Сервис `gigaedge` использует готовый образ с backend, SDK, моделями и `/dev/snd`; его данные лежат в volume `gigaedge-dev-data`. Сервис `web` запускает Vite с HMR и монтирует с хоста только frontend-исходники, общие типы, статические assets и конфигурацию Vite/Bun. Изменения `src/web` попадают в контейнер без пересборки образа.

После изменений `src/server` или общих API-контрактов `src/shared` выполните `docker compose -f compose.dev.yml up -d --build`. HMR обновляет frontend независимо от backend: без пересборки новый интерфейс может обратиться к отсутствующему в старом образе endpoint и получить `API endpoint не найден`.

`VITE_API_PROXY=http://gigaedge:8080` направляет API-запросы во внутреннюю сеть Compose. Порт UI меняется через `DEV_WEB_PORT`, порт API — через `API_PORT`. Frontend `node_modules` кэшируются в отдельном volume и не попадают на хост. Для остановки и удаления dev-контейнеров выполните `docker compose -f compose.dev.yml down`.

Для аудиотеста через PipeWire на рабочем ПК добавьте desktop override:

```bash
PIPEWIRE_SOCKET="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/pipewire-0" \
  docker compose -f compose.dev.yml -f compose.desktop.yml up -d
```

Без этого override выбор устройства `pipewire` приводит к `arecord: audio open error: Host is down`, потому что сокет рабочего стола не проброшен в backend-контейнер.

## Каталог устройств и синонимы

Вкладка **Дом и MCP** запрашивает `tools/list`, `homeassistant__GetLiveContext` и `/api/states`. Каталог показывает все объекты, открытые через **Expose** в HA: исходное имя, entity ID, домен, комнату, состояние, атрибуты и подходящие MCP-действия. Для инструментов доступны описание и JSON-схема аргументов; исходный Live Context можно раскрыть целиком.

Доступ LLM работает по принципу deny-by-default: после добавления устройства в HA и при обновлении GigaEdge все объекты скрыты. Переключатели устройств и комнат сохраняют allow-list в `/data/config.json` и применяются сразу. Комнатный переключатель разрешает или скрывает все текущие устройства комнаты; вновь появившиеся устройства остаются скрыты. MCP-proxy оставляет в Live Context и локальном словаре только разрешённые объекты и отклоняет прямые вызовы скрытых устройств и комнат, а также широкие `HassTurnOn`/`HassTurnOff` без явной цели.

Устройствам, комнатам и действиям можно задать локальное имя для ассистента и до 12 синонимов. Словарь хранится в `/data/config.json` и не переименовывает объекты в Home Assistant. SDK подключается к HA через локальный аутентифицированный MCP-proxy: локальные имена подставляются непосредственно в Live Context, в аргументах `name`/`area` переводятся обратно в исходные имена HA, а ответы действий снова локализуются для валидации SDK. Служебные и недоступные выключатели кондиционеров, SLZB и других интеграций скрываются из контекста модели, но остаются доступными в HA. Изменения применяются к следующим MCP-запросам без перезапуска ассистента.

Если в тексте команды явно названо локальное устройство, MCP-proxy пропускает `HassTurnOn`/`HassTurnOff` только для него. Выбранная моделью другая цель отклоняется до обращения к HA с записью причины в журнал.

После `HassTurnOn`/`HassTurnOff` для выключателей и светильников MCP-proxy берёт затронутые entity ID из ответа HA и до 5 секунд проверяет их фактическое состояние через `/api/states`. SDK получает исходный `action_done` только после подтверждения нужного состояния. Пустой список затронутых сущностей, ошибка проверки или несовпадение состояния возвращаются как ошибка действия и записываются в журнал с аргументами вызова.

## Диагностика

- Вкладка **Обзор** показывает состояние процесса, HA, RSS/CPU и выполняет текстовую команду через `--text --mute`. Без сохранённого токена запускается автономная проверка LLM через локальный MCP endpoint.
- Вкладка **Настройки** проверяет HA REST API и MCP, получает устройства через `aplay`/`arecord` и тестирует звук напрямую через ALSA или общий PipeWire. Остановите ассистента перед аудиотестом.
- Вкладка **Дом и MCP** показывает версию и протокол MCP Server, каталог HA, разрешения LLM для устройств и комнат, действия, схемы параметров, сырой контекст и позволяет сохранить локальные имена и синонимы.
- Вкладка **Журнал** получает stdout/stderr через SSE, фильтрует, скачивает и очищает `/data/logs/assistant.log`.
- Healthcheck: `GET /api/health`.

Сторонние компоненты и лицензии перечислены в `CREDITS.md`.
