import { useCallback, useEffect, useState } from "react";
import { Button } from "primereact/button";
import { Dropdown } from "primereact/dropdown";
import { InputSwitch } from "primereact/inputswitch";
import { InputText } from "primereact/inputtext";
import { Message } from "primereact/message";
import { Password } from "primereact/password";
import type { AudioDevicesResponse, ConfigUpdate, PublicAppConfig, SatelliteSettings } from "../../shared/types";
import { api } from "../api";

interface SettingsProps {
  config: PublicAppConfig;
  onSaved: (config: PublicAppConfig) => void;
  notify: (severity: "success" | "error" | "info", summary: string, detail?: string) => void;
}

interface FormState {
  haUrl: string;
  token: string;
  currentRoom: string;
  playbackDevice: string;
  captureDevice: string;
  autoStart: boolean;
  satellite: SatelliteSettings;
}

export default function Settings({ config, onSaved, notify }: SettingsProps) {
  const [form, setForm] = useState<FormState>({ ...config, token: "" });
  const [audio, setAudio] = useState<AudioDevicesResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ severity: "success" | "error" | "info"; text: string } | null>(null);

  const loadAudio = useCallback(async () => {
    try {
      setAudio(await api.audioDevices());
    } catch (error) {
      notify("error", "Не удалось получить аудиоустройства", error instanceof Error ? error.message : String(error));
    }
  }, [notify]);

  useEffect(() => {
    setForm({ ...config, token: "" });
  }, [config]);
  useEffect(() => {
    void loadAudio();
  }, [loadAudio]);

  function update<Key extends keyof FormState>(key: Key, value: FormState[Key]): void {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function updateSatellite(key: keyof SatelliteSettings, value: string): void {
    setForm((current) => ({ ...current, satellite: { ...current.satellite, [key]: Number(value) } }));
  }

  function report(severity: "success" | "error" | "info", summary: string, detail?: string): void {
    setFeedback({ severity, text: detail ? `${summary}: ${detail}` : summary });
    notify(severity, summary, detail);
  }

  async function testHa(): Promise<void> {
    setBusy("ha");
    try {
      const result = await api.testHa(form.haUrl, form.token);
      report("success", "Подключение установлено", result.message);
    } catch (error) {
      report("error", "Home Assistant недоступен", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function save(event?: React.FormEvent): Promise<boolean> {
    event?.preventDefault();
    setBusy("save");
    try {
      const update: ConfigUpdate = {
        haUrl: form.haUrl,
        currentRoom: form.currentRoom,
        playbackDevice: form.playbackDevice,
        captureDevice: form.captureDevice,
        autoStart: form.autoStart,
        satellite: form.satellite,
      };
      if (form.token) update.token = form.token;
      const saved = await api.saveConfig(update);
      onSaved(saved);
      setForm({ ...saved, token: "" });
      report("success", "Настройки сохранены", "Изменения применены к конфигурации ассистента");
      return true;
    } catch (error) {
      report("error", "Не удалось сохранить", error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function testAudio(kind: "playback" | "capture"): Promise<void> {
    setBusy(kind);
    try {
      const device = kind === "playback" ? form.playbackDevice : form.captureDevice;
      const result = await api.testAudio(kind, device, form.playbackDevice);
      report("success", "Аудиотест завершён", result.message);
    } catch (error) {
      report("error", "Аудиотест не выполнен", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  const playbackOptions = (audio?.playback ?? []).map((device) => ({
    value: device.id,
    label: `${device.cardName} · ${device.deviceName} (${device.id})`,
  }));
  const captureOptions = (audio?.capture ?? []).map((device) => ({
    value: device.id,
    label: `${device.cardName} · ${device.deviceName} (${device.id})`,
  }));

  return (
    <form className="page-stack settings-page" onSubmit={(event) => void save(event)}>
      <section className="settings-intro">
        <div><span className="section-label">Первичная настройка</span><h1>Подключение и звук</h1><p>Выберите устройства и сохраните конфигурацию. Home Assistant нужен для голосового запуска и управления домом; текстовая проверка модели работает без него.</p></div>
        <Button type="submit" label="Сохранить настройки" icon="pi pi-check" loading={busy === "save"} disabled={busy !== null} />
      </section>

      {feedback && <Message severity={feedback.severity} text={feedback.text} role={feedback.severity === "error" ? "alert" : "status"} />}

      <section className="surface-panel form-section">
        <div className="panel-heading"><div><span className="section-label">Шаг 1</span><h2>Home Assistant</h2></div><span className={`connection-dot ${config.hasToken ? "ready" : ""}`} /></div>
        <div className="form-grid">
          <label className="field wide"><span>Адрес Home Assistant</span><InputText value={form.haUrl} onChange={(event) => update("haUrl", event.target.value)} placeholder="http://192.168.1.10:8123" required /><small>Можно вставить адрес с `/api/mcp/assist` — путь будет нормализован.</small></label>
          <label className="field"><span>Долгоживущий токен</span><Password value={form.token} onChange={(event) => update("token", event.target.value)} placeholder={config.hasToken ? "Сохранён · введите для замены" : "Вставьте токен"} toggleMask feedback={false} inputClassName="full-width" /><small>Профиль HA → Безопасность → Долгоживущие токены.</small></label>
          <label className="field"><span>Комната ассистента</span><InputText value={form.currentRoom} onChange={(event) => update("currentRoom", event.target.value)} placeholder="Гостиная" /><small>Русское название зоны HA для команд без указания комнаты.</small></label>
        </div>
        <div className="form-actions"><Button type="button" label="Проверить подключение" icon="pi pi-link" outlined onClick={() => void testHa()} loading={busy === "ha"} disabled={!form.haUrl || (!form.token && !config.hasToken) || busy !== null} /><span>Требуется HA 2026.9+ и интеграция MCP Server.</span></div>
      </section>

      <section className="surface-panel form-section">
        <div className="panel-heading"><div><span className="section-label">Шаг 2</span><h2>Устройства ввода и вывода</h2></div><Button type="button" icon="pi pi-refresh" text rounded aria-label="Обновить аудиоустройства" tooltip="Обновить список" onClick={() => void loadAudio()} /></div>
        {audio?.error && <Message severity="warn" text={`ALSA: ${audio.error}. Пробросьте /dev/snd в контейнер.`} />}
        <div className="form-grid audio-grid">
          <label className="field"><span>Микрофон</span><Dropdown value={form.captureDevice} options={captureOptions} onChange={(event) => update("captureDevice", String(event.value))} placeholder="Выберите вход" filter emptyMessage="Устройства не найдены" /><small>Проверка запишет 3 секунды и проиграет их на динамик.</small></label>
          <div className="audio-test"><Button type="button" label="Проверить микрофон" icon="pi pi-microphone" severity="secondary" outlined onClick={() => void testAudio("capture")} loading={busy === "capture"} disabled={!form.captureDevice || !form.playbackDevice || busy !== null} /></div>
          <label className="field"><span>Динамик</span><Dropdown value={form.playbackDevice} options={playbackOptions} onChange={(event) => update("playbackDevice", String(event.value))} placeholder="Выберите выход" filter emptyMessage="Устройства не найдены" /><small>На ПК с PipeWire выберите «Системный звук». Прямой ALSA-адрес имеет вид hw:карта,устройство.</small></label>
          <div className="audio-test"><Button type="button" label="Проверить динамик" icon="pi pi-volume-up" severity="secondary" outlined onClick={() => void testAudio("playback")} loading={busy === "playback"} disabled={!form.playbackDevice || busy !== null} /></div>
        </div>
        <p className="form-note">Остановите ассистента перед аудиотестами: микрофон не может использоваться двумя процессами одновременно.</p>
      </section>

      <section className="surface-panel runtime-setting">
        <div><h2>Автозапуск</h2><p>Запускать голосового ассистента после старта контейнера, если конфигурация заполнена.</p></div>
        <InputSwitch checked={form.autoStart} onChange={(event) => update("autoStart", Boolean(event.value))} inputId="autostart" aria-label="Автозапуск ассистента" />
      </section>

      <section className="surface-panel form-section">
        <div className="panel-heading"><div><span className="section-label">Распределённые ноды</span><h2>Пул workers и таймауты</h2></div></div>
        <p className="muted">Новые таймауты применяются к новым сессиям. Worker остаётся закреплён за нодой на всё окно продолжения диалога.</p>
        <div className="form-grid timeout-grid">
          {([
            ["llmWorkersMin", "Workers минимум", 1, 2],
            ["llmWorkersMax", "Workers максимум", 1, 2],
            ["llmWorkerIdleTimeoutSeconds", "Простой worker, с", 30, 86400],
            ["llmWorkerStartupTimeoutSeconds", "Запуск worker, с", 10, 300],
            ["followUpTimeoutSeconds", "Продолжение диалога, с", 0, 60],
            ["speechStartTimeoutSeconds", "Начало речи, с", 2, 30],
            ["utteranceTimeoutSeconds", "Длина фразы, с", 5, 120],
            ["commandTimeoutSeconds", "LLM и MCP, с", 10, 300],
            ["playbackTimeoutSeconds", "Воспроизведение, с", 5, 180],
          ] as const).map(([key, label, min, max]) => <label className="field" key={key}><span>{label}</span><InputText type="number" min={min} max={max} value={String(form.satellite[key])} onChange={(event) => updateSatellite(key, event.target.value)} /></label>)}
        </div>
      </section>
    </form>
  );
}
