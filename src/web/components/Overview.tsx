import { useState } from "react";
import { Button } from "primereact/button";
import { InputText } from "primereact/inputtext";
import { Message } from "primereact/message";
import type { AssistantStatus, PublicAppConfig, TextCommandResult } from "../../shared/types";
import { api } from "../api";
import StatusTag from "./StatusTag";

interface OverviewProps {
  status: AssistantStatus;
  config: PublicAppConfig;
  onStatus: (status: AssistantStatus) => void;
  notify: (severity: "success" | "error" | "info", summary: string, detail?: string) => void;
}

function formatUptime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? `${hours} ч ${minutes} мин` : `${minutes} мин ${seconds % 60} с`;
}

function formatMemory(bytes: number): string {
  return bytes > 0 ? `${(bytes / 1024 / 1024).toFixed(0)} МБ` : "—";
}

export default function Overview({ status, config, onStatus, notify }: OverviewProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [command, setCommand] = useState("");
  const [textResult, setTextResult] = useState<TextCommandResult | null>(null);
  const active = status.state === "starting" || status.state === "running" || status.state === "stopping";

  async function action(name: "start" | "stop" | "restart"): Promise<void> {
    setBusy(name);
    try {
      onStatus(await api[name]());
      notify("success", name === "stop" ? "Ассистент остановлен" : name === "restart" ? "Ассистент перезапускается" : "Ассистент запускается");
    } catch (error) {
      notify("error", "Действие не выполнено", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function sendText(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy("text");
    setTextResult(null);
    try {
      const result = await api.text(command);
      setTextResult(result);
      onStatus(await api.status());
      if (result.exitCode === 0) notify("success", "Команда выполнена", result.answer ?? undefined);
      else notify("error", "Команда завершилась с ошибкой", `Код выхода: ${result.exitCode}`);
    } catch (error) {
      notify("error", "Текстовая проверка не выполнена", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page-stack">
      <section className="hero-panel">
        <div>
          <span className="section-label">Локальный голосовой контур</span>
          <h1>Дом слушает. Локально.</h1>
          <p>Скажите «Гига Ёж» и команду. Распознавание, модель и синтез речи выполняются на этом устройстве.</p>
        </div>
        <div className="hero-actions">
          <StatusTag state={status.state} />
          <div className="button-row">
            {!active ? (
              <Button label="Запустить" icon="pi pi-play" onClick={() => void action("start")} loading={busy === "start"} disabled={!config.configured || busy !== null} />
            ) : (
              <Button label="Остановить" icon="pi pi-stop" severity="danger" outlined onClick={() => void action("stop")} loading={busy === "stop"} disabled={busy !== null} />
            )}
            <Button label="Перезапустить" icon="pi pi-refresh" severity="secondary" outlined onClick={() => void action("restart")} loading={busy === "restart"} disabled={!config.configured || busy !== null} />
          </div>
        </div>
      </section>

      {!config.configured && <Message severity="info" text="Текстовая проверка модели доступна сразу. Для голосового ассистента выберите аудиоустройства и подключите Home Assistant в настройках." />}
      {status.lastError && <Message severity="error" text={status.lastError} />}

      <section className="metric-grid" aria-label="Метрики процесса">
        <div className="metric"><span>Home Assistant</span><strong>{status.haConnected ? "Подключён" : config.hasToken ? "Нет соединения" : "Не настроен"}</strong><small>MCP /api/mcp/assist</small></div>
        <div className="metric"><span>Модель</span><strong>{status.modelLoaded ? "Загружена" : "Неактивна"}</strong><small>GigaEdge LLM · CPU</small></div>
        <div className="metric"><span>Память RSS</span><strong>{formatMemory(status.memoryRssBytes)}</strong><small>PID {status.pid ?? "—"}</small></div>
        <div className="metric"><span>Процессор</span><strong>{active ? `${status.cpuPercent.toFixed(1)}%` : "—"}</strong><small>Время работы {formatUptime(status.uptimeSeconds)}</small></div>
      </section>

      <div className="content-grid">
        <section className="surface-panel">
          <div className="panel-heading"><div><span className="section-label">Диагностика</span><h2>Текстовая команда</h2></div><i className="pi pi-comments" aria-hidden="true" /></div>
          <p className="muted">{config.hasToken
            ? "Проверяет цепочку LLM → MCP → Home Assistant без микрофона. Голосовой процесс должен быть остановлен."
            : "Проверяет локальную LLM без микрофона и Home Assistant. Умный дом в автономном режиме не управляется."}</p>
          <form className="command-form" onSubmit={(event) => void sendText(event)}>
            <InputText value={command} onChange={(event) => setCommand(event.target.value)} placeholder="включи свет в гостиной" aria-label="Текстовая команда" disabled={active || busy !== null} />
            <Button type="submit" label="Выполнить" icon="pi pi-send" loading={busy === "text"} disabled={active || !command.trim() || busy !== null} />
          </form>
          {textResult && <div className="command-result"><span>Ответ ассистента</span><strong>{textResult.answer ?? "Ответ не получен"}</strong></div>}
        </section>

        <section className="surface-panel conversation-panel">
          <div className="panel-heading"><div><span className="section-label">Последняя сессия</span><h2>Диалог</h2></div><i className="pi pi-waveform" aria-hidden="true" /></div>
          <div className="dialog-line"><span>Запрос</span><p>{status.lastCommand ?? "Команды ещё не поступали"}</p></div>
          <div className="dialog-line answer"><span>Ответ</span><p>{status.lastAnswer ?? "Здесь появится ответ ассистента"}</p></div>
          <footer>Запусков: {status.starts} · Перезапусков: {status.restarts}</footer>
        </section>
      </div>
    </div>
  );
}
