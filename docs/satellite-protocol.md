# Протокол голосовых нод GigaEdge, версия 1

Нормативная спецификация для `gigaedge-satellite-rpi` и `gigaedge-satellite-esp32`. Нода подключается к `wss://<server>/api/satellite/ws?node_id=<id>` с заголовком `Authorization: Bearer <node token>` и проверяет SHA-256 fingerprint сертификата. Нешифрованный `ws://` допускается только для локальной разработки.

## Envelope и доставка

Каждое JSON-сообщение содержит `protocol_version: 1`, `message_id` (UUID), `type`, `node_id`. События сессии содержат `session_id`, воспроизведение — `playback_id`. Максимальный размер сообщения — 64 КиБ. Первое сообщение ноды — `hello`.

Команда подтверждается сообщением `command.result` с `correlation_id`, `ok` и, при ошибке, `error`. Повтор `message_id` игнорируется. Heartbeat — `ping`/`pong`; рекомендуемый интервал — 20 секунд. События неизвестной или закрытой сессии отбрасываются.

Пример `hello`:

```json
{
  "protocol_version": 1,
  "message_id": "9a3b1ee4-36f4-4b6b-bb68-aa92fc01ad12",
  "type": "hello",
  "node_id": "sat-kitchen-01",
  "firmware": "1.0.0",
  "capabilities": {
    "microphone": true,
    "speaker": true,
    "opus": true,
    "capture_sample_rates": [16000],
    "playback_sample_rates": [24000],
    "sound_effects": true,
    "rtcp": true
  }
}
```

## Сообщения

| Тип | Направление | Основные поля |
|---|---|---|
| `hello` | нода → сервер | `firmware`, `capabilities` |
| `configuration`, `configuration.updated` | сервер → нода | `name`, `room_id`, `ha_area_id`, `microphone`, `speaker`, `volume`, `speaker_mute`, `sound_effects_enabled` |
| `stream.configure` | сервер → нода | `server_host`, `server_port`, `codec`, `capture`, `playback` |
| `stream.state` | нода → сервер | `playback_host`, `playback_port`, `codec` |
| `session.started` | сервер → нода | `room_id`, `worker_id` |
| `session.state` | сервер → нода | `starting`, `listening`, `processing`, `speaking`, `follow_up` |
| `session.stop` | сервер → нода | `reason` |
| `playback.start` | сервер → нода | `playback_id`, `codec`, `sample_rate: 24000` |
| `playback.stop` | сервер → нода | конец RTP основного потока |
| `playback.finished` | нода → сервер | фактическое завершение воспроизведения |
| `sound.play` | сервер → нода | `sound`: `wake`, `listen`, `listening_end`, `busy` |
| `volume.set` | сервер → нода | `volume`: 0–1 |
| `speaker_mute.set` | сервер → нода | `muted` |
| `microphone.set` | сервер → нода | `enabled`; нода останавливает/запускает захват и RTP локально |
| `restart` | сервер → нода | перезапуск сервиса или MCU |
| `command.result` | обе стороны | `correlation_id`, `ok`, `error` |
| `telemetry` | нода → сервер | `rssi`, `jitter_ms`, `rtt_ms`, `packets_lost`, `buffer_ms`, `cpu_percent`, `memory_bytes` |
| `ping`, `pong`, `error` | обе стороны | heartbeat и структурированная ошибка |

## RTP/RTCP

RTPv2, UDP, один SSRC и dynamic payload type на направление. Значения согласуются через `stream.configure`; чужие и устаревшие SSRC/payload type отбрасываются. Нода сообщает адрес обратного RTP через `stream.state`. Порт RTCP — RTP + 1.

- Микрофон: mono PCM16 little-endian 16 кГц до кодирования; кадр 20 мс.
- Динамик: mono PCM16 little-endian 24 кГц до кодирования; кадр 20 мс.
- Opus: VBR, 24 Кбит/с, in-band FEC, DTX off, RTP clock 48 кГц, timestamp +960 за кадр.
- Отладочный PCM16: те же 20 мс, 640 байт payload у микрофона и 960 байт у динамика; RTP clock также 48 кГц, timestamp +960.
- Capture payload type: 96 (PCM16) или 97 (Opus). Playback payload type: 98 (PCM16) или 99 (Opus).
- Непрерывный capture обязателен при включённом микрофоне. Jitter buffer, reordering, дедупликация и PLC обязательны. Pre-roll на сервере — 1 секунда.
- RTCP Sender Report/Receiver Report отправляются каждые 5 секунд; телеметрия передаёт потери, jitter, RTT и заполнение буфера.

## Media adapter framing

Внутренний протокол между Bun и `gigaedge_media_adapter`: 1 байт типа, 4 байта big-endian длины payload, payload. Максимум 2 МиБ.

Вход: `1` — PCM16 16 кГц, `2` — текстовая отладочная команда, `3` — reset истории/KV-cache, `4` — cancel, `5` — activation после центрального wake word или перед follow-up, `6` — ping, `7` — stop, `9` — очистка аудиобуфера перед follow-up. Выход: `1` — JSON-событие (`ready`, `session.started`, `command.final`, `answer`, `tts.started`, `tts.finished`, `reset`, `pong`), `2` — PCM16 TTS 24 кГц.

`--spotter-only <model dir>` запускает только внешний PCM → spotter. `--ha-url <url> <model dir>` запускает полный долгоживущий ASR → LLM/MCP → TTS worker.
