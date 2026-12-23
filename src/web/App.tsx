import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "primereact/button";
import { ProgressSpinner } from "primereact/progressspinner";
import type { AssistantStatus, PublicAppConfig } from "../shared/types";
import { api } from "./api";
import Catalog from "./components/Catalog";
import Logs from "./components/Logs";
import Overview from "./components/Overview";
import Satellites from "./components/Satellites";
import Settings from "./components/Settings";
import StatusTag from "./components/StatusTag";

type NoticeSeverity = "success" | "error" | "info";
interface Notice {
  id: number;
  severity: NoticeSeverity;
  summary: string;
  detail?: string;
}
const navigation = [
  { label: "Обзор", icon: "pi pi-objects-column" },
  { label: "Настройки", icon: "pi pi-sliders-h" },
  { label: "Ноды", icon: "pi pi-microphone" },
  { label: "Дом и MCP", icon: "pi pi-sitemap" },
  { label: "Журнал", icon: "pi pi-align-left" },
];

export default function App() {
  const notificationId = useRef(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [config, setConfig] = useState<PublicAppConfig | null>(null);
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [activeTab, setActiveTab] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const notify = useCallback((severity: NoticeSeverity, summary: string, detail?: string) => {
    const id = ++notificationId.current;
    const next: Notice = { id, severity, summary };
    if (detail) next.detail = detail;
    setNotice(next);
    setTimeout(() => setNotice((current) => current?.id === id ? null : current), severity === "error" ? 7000 : 4000);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.status());
    } catch {
      // The last known state stays visible while the server reconnects.
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [nextConfig, nextStatus] = await Promise.all([api.config(), api.status()]);
      setConfig(nextConfig);
      setStatus(nextStatus);
      if (!nextConfig.configured) setActiveTab(1);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => void refreshStatus(), 3000);
    return () => clearInterval(timer);
  }, [refreshStatus]);

  return (
    <div className="app-shell">
      {notice && <div className={`app-notice ${notice.severity}`} role={notice.severity === "error" ? "alert" : "status"}>
        <i className={`pi ${notice.severity === "success" ? "pi-check-circle" : notice.severity === "error" ? "pi-exclamation-circle" : "pi-info-circle"}`} aria-hidden="true" />
        <div><strong>{notice.summary}</strong>{notice.detail && <p>{notice.detail}</p>}</div>
        <button type="button" onClick={() => setNotice(null)} aria-label="Закрыть уведомление"><i className="pi pi-times" aria-hidden="true" /></button>
      </div>}
      <header className="topbar">
        <button className="brand" type="button" onClick={() => setActiveTab(0)} aria-label="GigaEdge — на обзор">
          <svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 3 34.66 11.5v17L20 37 5.34 28.5v-17L20 3Z" /><path d="m20 10 8.66 5v10L20 30l-8.66-5V15l8.66-5Z" /><circle cx="20" cy="20" r="3" /></svg>
          <span><strong>GigaEdge</strong><small>HOME ASSISTANT</small></span>
        </button>
        <nav className="main-nav" aria-label="Основная навигация">
          {navigation.map((item, index) => <button type="button" key={item.label} className={activeTab === index ? "active" : ""} aria-current={activeTab === index ? "page" : undefined} onClick={() => setActiveTab(index)}><i className={item.icon} aria-hidden="true" /><span>{item.label}</span></button>)}
        </nav>
        <div className="topbar-status">{status && <StatusTag state={status.state} />}</div>
      </header>

      <main className="main-content">
        {loading ? <div className="loading-state"><ProgressSpinner strokeWidth="4" /><p>Загрузка конфигурации…</p></div> : loadError ? <div className="loading-state"><i className="pi pi-exclamation-circle" /><h1>Сервер недоступен</h1><p>{loadError}</p><Button label="Повторить" icon="pi pi-refresh" onClick={() => void load()} /></div> : config && status ? (
          <>
            <div className={activeTab === 0 ? "tab-page" : "tab-page"} hidden={activeTab !== 0}><Overview status={status} config={config} onStatus={setStatus} notify={notify} /></div>
            <div className="tab-page" hidden={activeTab !== 1}><Settings config={config} onSaved={(next) => { setConfig(next); void refreshStatus(); }} notify={notify} /></div>
            <div className="tab-page" hidden={activeTab !== 2}><Satellites config={config} notify={notify} /></div>
            <div className="tab-page" hidden={activeTab !== 3}><Catalog config={config} notify={notify} /></div>
            <div className="tab-page" hidden={activeTab !== 4}><Logs notify={notify} /></div>
          </>
        ) : null}
      </main>
      <footer className="app-footer"><span>GigaEdge SDK · локальный inference</span><span>Активационное слово: «Гига Ёж»</span></footer>
    </div>
  );
}
