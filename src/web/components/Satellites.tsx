import { useCallback, useEffect, useState } from "react";
import { Button } from "primereact/button";
import { Dialog } from "primereact/dialog";
import { InputSwitch } from "primereact/inputswitch";
import { InputText } from "primereact/inputtext";
import { Message } from "primereact/message";
import type { PublicAppConfig, SatelliteNode, SatelliteOverview, SatelliteToken } from "../../shared/types";
import { api } from "../api";

interface SatellitesProps {
  config: PublicAppConfig;
  notify: (severity: "success" | "error" | "info", summary: string, detail?: string) => void;
}

interface NodeDraft {
  name: string;
  roomId: string;
  haAreaId: string;
  volume: string;
}

const emptyCreate = { nodeId: "", name: "", roomId: "", haAreaId: "" };
const stateNames: Record<string, string> = {
  offline: "Не в сети",
  unassigned: "Нет комнаты",
  idle: "Слушает фразу",
  starting: "Активация",
  listening: "Слушает",
  processing: "Обрабатывает",
  speaking: "Отвечает",
  error: "Ошибка",
};

export default function Satellites({ config, notify }: SatellitesProps) {
  const [overview, setOverview] = useState<SatelliteOverview | null>(null);
  const [drafts, setDrafts] = useState<Record<string, NodeDraft>>({});
  const [creating, setCreating] = useState(false);
  const [createForm, setCreateForm] = useState(emptyCreate);
  const [provision, setProvision] = useState<SatelliteToken | null>(null);
  const [integrationToken, setIntegrationToken] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const apply = useCallback((value: SatelliteOverview) => {
    setOverview(value);
    setDrafts(Object.fromEntries(value.nodes.map((node) => [node.nodeId, {
      name: node.name,
      roomId: node.roomId,
      haAreaId: node.haAreaId,
      volume: String(node.volume),
    }])));
  }, []);

  const load = useCallback(async () => {
    try {
      apply(await api.satellites());
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [apply]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [load]);

  async function run(key: string, action: () => Promise<void>): Promise<void> {
    setBusy(key);
    try {
      await action();
      await load();
    } catch (reason) {
      notify("error", "Операция не выполнена", reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy("");
    }
  }

  function draft(node: SatelliteNode): NodeDraft {
    return drafts[node.nodeId] ?? { name: node.name, roomId: node.roomId, haAreaId: node.haAreaId, volume: String(node.volume) };
  }

  function change(nodeId: string, key: keyof NodeDraft, value: string): void {
    setDrafts((current) => ({ ...current, [nodeId]: { ...current[nodeId]!, [key]: value } }));
  }

  async function create(): Promise<void> {
    await run("create", async () => {
      const result = await api.createSatellite(createForm);
      setProvision(result);
      setCreateForm(emptyCreate);
      setCreating(false);
    });
  }

  const wsUrl = provision ? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/satellite/ws?node_id=${encodeURIComponent(provision.node.nodeId)}` : "";

  return (
    <div className="page-stack satellites-page">
      <section className="settings-intro">
        <div><span className="section-label">RTP/Opus + WSS · протокол 1</span><h1>Голосовые ноды</h1><p>До четырёх Raspberry Pi или ESP32-S3. Сервер распознаёт «Гига Ёж», фиксирует комнату вызова и возвращает голосовой ответ только на исходную ноду.</p></div>
        <div className="button-row"><Button label="Integration token" icon="pi pi-key" outlined onClick={() => void run("integration", async () => setIntegrationToken((await api.integrationToken()).token))} /><Button label="Добавить ноду" icon="pi pi-plus" onClick={() => setCreating(true)} disabled={overview?.nodes.length === 4} /></div>
      </section>
      {error && <Message severity="error" text={error} />}
      {integrationToken && <Message severity="info" text={`Integration token показывается один раз: ${integrationToken}`} />}

      <div className="metric-grid">
        <div className="metric"><span>Ноды</span><strong>{overview?.nodes.length ?? 0} / 4</strong><small>независимые RTP-потоки</small></div>
        <div className="metric"><span>В сети</span><strong>{overview?.nodes.filter((node) => node.online).length ?? 0}</strong><small>постоянный WSS</small></div>
        <div className="metric"><span>LLM workers</span><strong>{overview?.workers.length ?? 0}</strong><small>{overview?.workers.filter((worker) => worker.state === "busy").length ?? 0} занято</small></div>
        <div className="metric"><span>Сессии</span><strong>{overview?.sessions.filter((session) => !["closed", "error"].includes(session.state)).length ?? 0}</strong><small>без общей очереди</small></div>
      </div>

      {overview?.nodes.length === 0 && <section className="surface-panel empty-nodes"><i className="pi pi-microphone" /><h2>Добавьте первую ноду</h2><p className="muted">Сервер создаст отдельный токен. Запишите его на устройство вместе с постоянным node_id, WSS-адресом и fingerprint.</p></section>}

      <div className="satellite-grid">
        {overview?.nodes.map((node) => {
          const value = draft(node);
          const active = overview.sessions.find((session) => session.sessionId === node.sessionId);
          return <section className="surface-panel satellite-card" key={node.nodeId}>
            <div className="panel-heading"><div><span className="section-label">{node.nodeId}</span><h2>{node.name}</h2></div><span className={`satellite-state ${node.online ? "online" : ""}`}><i className="pi pi-circle-fill" />{stateNames[node.state] ?? node.state}</span></div>
            <div className="form-grid">
              <label className="field"><span>Имя</span><InputText value={value.name} onChange={(event) => change(node.nodeId, "name", event.target.value)} /></label>
              <label className="field"><span>Комната GigaEdge</span><InputText value={value.roomId} onChange={(event) => change(node.nodeId, "roomId", event.target.value)} placeholder="Кухня" /></label>
              <label className="field"><span>HA Area ID</span><InputText value={value.haAreaId} onChange={(event) => change(node.nodeId, "haAreaId", event.target.value)} placeholder="kitchen" /></label>
              <label className="field"><span>Громкость 0–1</span><InputText type="number" min={0} max={1} step={0.05} value={value.volume} onChange={(event) => change(node.nodeId, "volume", event.target.value)} /></label>
            </div>
            <div className="satellite-controls">
              <label><InputSwitch checked={node.microphone} onChange={(event) => void run(`${node.nodeId}-mic`, () => api.updateSatellite(node.nodeId, { microphone: Boolean(event.value) }).then(() => {}))} /><span>Микрофон</span></label>
              <label><InputSwitch checked={node.speakerMute} onChange={(event) => void run(`${node.nodeId}-mute`, () => api.updateSatellite(node.nodeId, { speakerMute: Boolean(event.value) }).then(() => {}))} /><span>Mute</span></label>
              <label><InputSwitch checked={node.soundEffectsEnabled} onChange={(event) => void run(`${node.nodeId}-sound`, () => api.updateSatellite(node.nodeId, { soundEffectsEnabled: Boolean(event.value) }).then(() => {}))} /><span>Сигналы</span></label>
            </div>
            <div className="satellite-diagnostics">
              <span>Прошивка <strong>{node.firmware || "—"}</strong></span>
              <span>RTP <strong>{node.stream ? `${node.stream.codec} · :${node.stream.capturePort}` : "—"}</strong></span>
              <span>RSSI <strong>{node.telemetry?.rssi ?? "—"}</strong></span>
              <span>Jitter <strong>{node.telemetry?.jitterMs != null ? `${node.telemetry.jitterMs} мс` : "—"}</strong></span>
            </div>
            {active && <div className="session-line"><span>{active.state} · {active.workerId}</span><p>{active.command || "Ожидание команды"}{active.answer ? ` → ${active.answer}` : ""}</p></div>}
            <div className="button-row satellite-actions">
              <Button label="Сохранить" icon="pi pi-check" loading={busy === `${node.nodeId}-save`} onClick={() => void run(`${node.nodeId}-save`, () => api.updateSatellite(node.nodeId, {
                name: value.name,
                roomId: value.roomId,
                haAreaId: value.haAreaId,
                volume: Number(value.volume),
              }).then(() => {}))} />
              <Button icon="pi pi-refresh" outlined tooltip="Ротация токена" onClick={() => void run(`${node.nodeId}-token`, async () => setProvision(await api.rotateSatelliteToken(node.nodeId)))} />
              <Button icon="pi pi-replay" outlined tooltip="Перезапустить ноду" disabled={!node.online} onClick={() => void run(`${node.nodeId}-restart`, () => api.restartSatellite(node.nodeId).then(() => {}))} />
              <Button icon="pi pi-ban" outlined severity="danger" tooltip="Отозвать токен" onClick={() => void run(`${node.nodeId}-revoke`, () => api.revokeSatelliteToken(node.nodeId).then(() => {}))} />
              <Button icon="pi pi-trash" text severity="danger" tooltip="Удалить ноду" onClick={() => void run(`${node.nodeId}-delete`, () => api.deleteSatellite(node.nodeId).then(() => {}))} />
            </div>
          </section>;
        })}
      </div>

      {overview && overview.workers.length > 0 && <section className="surface-panel">
        <div className="panel-heading"><div><span className="section-label">Изоляция контекста</span><h2>Workers и последние сессии</h2></div></div>
        <div className="worker-list">{overview.workers.map((worker) => <div key={worker.workerId}><code>{worker.workerId}</code><span>{worker.state} · {worker.roomId || "без комнаты"}</span><span>RSS {(worker.memoryRssBytes / 1024 / 1024).toFixed(0)} МБ · пик {(worker.peakMemoryRssBytes / 1024 / 1024).toFixed(0)} МБ</span></div>)}</div>
      </section>}

      <Dialog header="Новая голосовая нода" visible={creating} onHide={() => setCreating(false)} className="satellite-dialog">
        <div className="form-grid">
          <label className="field"><span>Постоянный node_id</span><InputText value={createForm.nodeId} onChange={(event) => setCreateForm({ ...createForm, nodeId: event.target.value })} placeholder="sat-kitchen-01" /></label>
          <label className="field"><span>Имя</span><InputText value={createForm.name} onChange={(event) => setCreateForm({ ...createForm, name: event.target.value })} placeholder="Кухня" /></label>
          <label className="field"><span>Комната</span><InputText value={createForm.roomId} onChange={(event) => setCreateForm({ ...createForm, roomId: event.target.value })} placeholder="Кухня" /></label>
          <label className="field"><span>HA Area ID</span><InputText value={createForm.haAreaId} onChange={(event) => setCreateForm({ ...createForm, haAreaId: event.target.value })} placeholder="kitchen" /></label>
        </div>
        <div className="form-actions"><Button label="Создать и выдать токен" icon="pi pi-key" loading={busy === "create"} onClick={() => void create()} /></div>
      </Dialog>

      <Dialog header="Provisioning ноды" visible={provision !== null} onHide={() => setProvision(null)} className="satellite-dialog" footer={<Button label="Готово" onClick={() => setProvision(null)} />}>
        <Message severity="warn" text="Токен показывается только сейчас. В реестре сохранён только его SHA-256." />
        {provision && <div className="provision-fields">
          <label className="field"><span>node_id</span><InputText readOnly value={provision.node.nodeId} /></label>
          <label className="field"><span>WSS URL</span><InputText readOnly value={wsUrl} /></label>
          <label className="field"><span>Токен ноды</span><InputText readOnly value={provision.token} /></label>
          <label className="field"><span>Fingerprint SHA-256</span><InputText readOnly value={config.tlsFingerprint || "Настройте TLS certificate на сервере"} /></label>
        </div>}
      </Dialog>
    </div>
  );
}
