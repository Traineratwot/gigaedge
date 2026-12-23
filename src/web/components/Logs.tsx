import { useEffect, useMemo, useRef, useState } from "react";
import Fuse from "fuse.js";
import { Button } from "primereact/button";
import { ConfirmDialog } from "primereact/confirmdialog";
import { Dropdown } from "primereact/dropdown";
import { InputText } from "primereact/inputtext";
import type { LogEntry, LogLevel } from "../../shared/types";
import { api } from "../api";

interface LogsProps {
  notify: (severity: "success" | "error" | "info", summary: string, detail?: string) => void;
}

export default function Logs({ notify }: LogsProps) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [filter, setFilter] = useState("");
  const [level, setLevel] = useState<"all" | LogLevel>("all");
  const [paused, setPaused] = useState(false);
  const [connected, setConnected] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void api.logs().then(setEntries).catch((error: unknown) => notify("error", "Журнал недоступен", error instanceof Error ? error.message : String(error)));
    const events = new EventSource("/api/events");
    events.addEventListener("log", (event) => {
      const entry = JSON.parse((event as MessageEvent<string>).data) as LogEntry;
      setEntries((current) => current.some((item) => item.id === entry.id) ? current : [...current.slice(-1499), entry]);
    });
    events.onopen = () => setConnected(true);
    events.onerror = () => setConnected(false);
    return () => events.close();
  }, [notify]);

  useEffect(() => {
    if (!paused) endRef.current?.scrollIntoView({ block: "nearest" });
  }, [entries, paused]);

  async function clear(): Promise<void> {
    try {
      await api.clearLogs();
      setEntries([]);
      setConfirmClear(false);
      notify("success", "Журнал очищен");
    } catch (error) {
      notify("error", "Не удалось очистить журнал", error instanceof Error ? error.message : String(error));
    }
  }

  const levelEntries = useMemo(() => entries.filter((entry) => level === "all" || entry.level === level), [entries, level]);
  const logSearch = useMemo(() => new Fuse(levelEntries, {
    keys: [{ name: "message", weight: 2 }, { name: "source", weight: 1 }],
    threshold: 0.35,
    ignoreLocation: true,
    ignoreFieldNorm: true,
  }), [levelEntries]);
  const visible = useMemo(() => filter.trim()
    ? logSearch.search(filter.trim()).map((result) => result.item)
    : levelEntries, [filter, levelEntries, logSearch]);

  return (
    <section className="logs-page">
      <div className="logs-heading">
        <div><span className="section-label">stdout · stderr · системные события</span><h1>Журнал ассистента</h1><p>Распознанные запросы, ответы, MCP-вызовы и ошибки процесса в реальном времени.</p></div>
        <span className={`stream-state ${connected ? "online" : ""}`}><i className="pi pi-circle-fill" />{connected ? "Поток подключён" : "Переподключение"}</span>
      </div>
      <div className="log-toolbar">
        <InputText value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Поиск по журналу" aria-label="Поиск по журналу" />
        <Dropdown value={level} options={[{ value: "all", label: "Все уровни" }, { value: "info", label: "Информация" }, { value: "warn", label: "Предупреждения" }, { value: "error", label: "Ошибки" }]} onChange={(event) => setLevel(event.value as "all" | LogLevel)} aria-label="Уровень журнала" />
        <Button label={paused ? "Возобновить" : "Пауза"} icon={paused ? "pi pi-play" : "pi pi-pause"} severity="secondary" outlined onClick={() => setPaused((value) => !value)} />
        <Button label="Скачать" icon="pi pi-download" severity="secondary" outlined onClick={() => { window.location.href = "/api/logs/download"; }} />
        <Button label="Очистить" icon="pi pi-trash" severity="danger" text onClick={() => setConfirmClear(true)} />
      </div>
      <div className="log-console" role="log" aria-label="События ассистента" tabIndex={0}>
        {visible.length === 0 ? <div className="empty-log"><i className="pi pi-inbox" /><p>События появятся после запуска ассистента.</p></div> : visible.map((entry) => (
          <div className={`log-row level-${entry.level}`} key={entry.id}>
            <time dateTime={entry.timestamp}>{new Date(entry.timestamp).toLocaleTimeString("ru-RU")}</time>
            <span className="log-level">{entry.level.toUpperCase()}</span>
            <span className="log-source">{entry.source}</span>
            <code>{entry.message}</code>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="log-footer"><span>{visible.length} из {entries.length} событий</span><span>Файл: /data/logs/assistant.log · ротация 5 МБ</span></div>
      <ConfirmDialog visible={confirmClear} onHide={() => setConfirmClear(false)} header="Очистить журнал?" message="Текущий файл и события в памяти будут удалены." acceptLabel="Очистить" rejectLabel="Отмена" acceptClassName="p-button-danger" accept={() => void clear()} reject={() => setConfirmClear(false)} />
    </section>
  );
}
