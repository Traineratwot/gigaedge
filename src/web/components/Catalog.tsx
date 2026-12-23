import { useCallback, useEffect, useMemo, useState } from "react";
import Fuse from "fuse.js";
import { Button } from "primereact/button";
import { InputSwitch } from "primereact/inputswitch";
import { InputText } from "primereact/inputtext";
import { Message } from "primereact/message";
import type { AssistantAlias, AssistantAliasKind, HaAccess, HaArea, HaDevice, McpCatalog, PublicAppConfig } from "../../shared/types";
import { api } from "../api";

interface CatalogProps {
  config: PublicAppConfig;
  notify: (severity: "success" | "error" | "info", summary: string, detail?: string) => void;
}

interface AliasDraft {
  name: string;
  aliases: string;
}

const domainActions: Record<string, string[]> = {
  light: ["HassTurnOn", "HassTurnOff", "HassLightSet"],
  switch: ["HassTurnOn", "HassTurnOff"],
  fan: ["HassTurnOn", "HassTurnOff"],
  climate: ["HassTurnOn", "HassTurnOff", "HassClimateSetTemperature"],
  media_player: ["HassTurnOn", "HassTurnOff", "HassSetVolume", "HassMediaPause", "HassMediaUnpause", "HassMediaNext", "HassMediaPrevious"],
  vacuum: ["HassTurnOn", "HassTurnOff", "HassVacuumStart", "HassVacuumReturnToBase"],
  humidifier: ["HassTurnOn", "HassTurnOff"],
  water_heater: ["HassTurnOn", "HassTurnOff"],
  script: ["HassTurnOn"],
  scene: ["HassTurnOn"],
  automation: ["HassTurnOn", "HassTurnOff"],
};

function draftKey(kind: AssistantAliasKind, target: string): string {
  return JSON.stringify([kind, target]);
}

function aliasesValue(value: string): string[] {
  return [...new Set(value.split(/[,;\n]/).map((alias) => alias.trim()).filter(Boolean))];
}

function accessFromCatalog(catalog: McpCatalog): HaAccess {
  return {
    devices: catalog.devices.filter((device) => device.allowed).map((device) => device.name),
    areas: catalog.areas.filter((area) => area.allowed).map((area) => area.name),
  };
}

function applyAccess(catalog: McpCatalog, access: HaAccess): McpCatalog {
  const devices = catalog.devices.map((device) => ({ ...device, allowed: access.devices.includes(device.name) }));
  const areas = catalog.areas.map((area) => {
    const areaDevices = devices.filter((device) => device.area === area.name);
    const allowedDeviceCount = areaDevices.filter((device) => device.allowed).length;
    return { ...area, allowedDeviceCount, allowed: areaDevices.length > 0 && allowedDeviceCount === areaDevices.length };
  });
  return { ...catalog, devices, areas };
}

export default function CatalogView({ config, notify }: CatalogProps) {
  const [catalog, setCatalog] = useState<McpCatalog | null>(null);
  const [access, setAccess] = useState<HaAccess>({ devices: [], areas: [] });
  const [drafts, setDrafts] = useState<Record<string, AliasDraft>>({});
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<"load" | "save" | "access" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy("load");
    setError(null);
    try {
      const result = await api.catalog();
      const nextDrafts: Record<string, AliasDraft> = {};
      for (const device of result.devices) nextDrafts[draftKey("device", device.name)] = { name: device.assistantName, aliases: device.aliases.join(", ") };
      for (const area of result.areas) nextDrafts[draftKey("room", area.name)] = { name: area.assistantName, aliases: area.aliases.join(", ") };
      for (const tool of result.tools) nextDrafts[draftKey("action", tool.name)] = { name: tool.assistantName, aliases: tool.aliases.join(", ") };
      setCatalog(result);
      setAccess(accessFromCatalog(result));
      setDrafts(nextDrafts);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    if (config.hasToken) void load();
  }, [config.hasToken, load]);

  function draft(kind: AssistantAliasKind, target: string): AliasDraft {
    return drafts[draftKey(kind, target)] ?? { name: target, aliases: "" };
  }

  function updateDraft(kind: AssistantAliasKind, target: string, field: keyof AliasDraft, value: string): void {
    const key = draftKey(kind, target);
    setDrafts((current) => ({ ...current, [key]: { ...current[key] ?? { name: target, aliases: "" }, [field]: value } }));
  }

  function aliasFields(kind: AssistantAliasKind, target: string): React.ReactNode {
    const value = draft(kind, target);
    return <div className="alias-fields">
      <label className="field"><span>Имя для ассистента</span><InputText value={value.name} onChange={(event) => updateDraft(kind, target, "name", event.target.value)} /></label>
      <label className="field"><span>Синонимы через запятую</span><InputText value={value.aliases} onChange={(event) => updateDraft(kind, target, "aliases", event.target.value)} placeholder="лампа, освещение, светильник" /></label>
    </div>;
  }

  function availableActions(device: HaDevice): string[] {
    if (!catalog) return [];
    const suffixes = domainActions[device.domain] ?? [];
    return catalog.tools.filter((tool) => suffixes.some((suffix) => tool.name.endsWith(suffix))).map((tool) => tool.name.replace(/^.*__/, ""));
  }

  async function changeAccess(next: HaAccess): Promise<void> {
    if (!catalog) return;
    const previous = access;
    setBusy("access");
    setError(null);
    setAccess(next);
    setCatalog(applyAccess(catalog, next));
    try {
      const saved = await api.saveAccess(next);
      setAccess(saved.access);
      setCatalog((current) => current ? applyAccess(current, saved.access) : current);
      notify("success", "Доступ LLM обновлён", `Разрешено устройств: ${saved.access.devices.length}. Изменения уже действуют в MCP.`);
    } catch (reason) {
      setAccess(previous);
      setCatalog(applyAccess(catalog, previous));
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      notify("error", "Не удалось сохранить доступ LLM", message);
    } finally {
      setBusy(null);
    }
  }

  function toggleDevice(device: HaDevice): void {
    const devices = new Set(access.devices);
    const areas = new Set(access.areas);
    if (device.allowed) devices.delete(device.name);
    else devices.add(device.name);
    if (device.area && catalog) {
      const allAllowed = catalog.devices.filter((candidate) => candidate.area === device.area)
        .every((candidate) => devices.has(candidate.name));
      if (allAllowed) areas.add(device.area);
      else areas.delete(device.area);
    }
    void changeAccess({ devices: [...devices], areas: [...areas] });
  }

  function toggleArea(area: HaArea): void {
    if (!catalog) return;
    const devices = new Set(access.devices);
    const areas = new Set(access.areas);
    const areaDevices = catalog.devices.filter((device) => device.area === area.name);
    if (area.allowed) {
      areas.delete(area.name);
      for (const device of areaDevices) devices.delete(device.name);
    } else {
      areas.add(area.name);
      for (const device of areaDevices) devices.add(device.name);
    }
    void changeAccess({ devices: [...devices], areas: [...areas] });
  }

  async function save(): Promise<void> {
    if (!catalog) return;
    setBusy("save");
    setError(null);
    try {
      const aliases: AssistantAlias[] = [];
      const add = (kind: AssistantAliasKind, target: string) => {
        const value = draft(kind, target);
        const names = aliasesValue(value.aliases);
        if (value.name.trim() && (value.name.trim() !== target || names.length > 0)) {
          aliases.push({ kind, target, name: value.name.trim(), aliases: names });
        }
      };
      for (const device of catalog.devices) add("device", device.name);
      for (const area of catalog.areas) add("room", area.name);
      for (const tool of catalog.tools) add("action", tool.name);
      await api.saveAliases(aliases);
      notify("success", "Словарь сохранён", `Записей: ${aliases.length}. Новые имена уже используются в MCP.`);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      notify("error", "Не удалось сохранить словарь", message);
    } finally {
      setBusy(null);
    }
  }

  const deviceSearch = useMemo(() => {
    const items = catalog?.devices.map((device) => {
      const alias = draft("device", device.name);
      return { device, name: device.name, id: device.id, area: device.area, domain: device.domain, assistantName: alias.name, aliases: alias.aliases };
    }) ?? [];
    return new Fuse(items, {
      keys: [
        { name: "name", weight: 3 },
        { name: "assistantName", weight: 3 },
        { name: "aliases", weight: 2 },
        { name: "id", weight: 1.5 },
        { name: "area", weight: 1 },
        { name: "domain", weight: 0.5 },
      ],
      threshold: 0.35,
      ignoreLocation: true,
    });
  }, [catalog, drafts]);
  const devices = useMemo(() => {
    if (!catalog) return [];
    if (!filter.trim()) return catalog.devices;
    return deviceSearch.search(filter.trim()).map((result) => result.item.device);
  }, [catalog, deviceSearch, filter]);

  return <div className="page-stack catalog-page">
    <section className="settings-intro">
      <div><span className="section-label">Каталог Home Assistant</span><h1>Дом и MCP</h1><p>Управляйте тем, какие объекты видит модель, и задавайте им локальные имена. По умолчанию все устройства скрыты от LLM; каталог показывает объекты, открытые через Expose в Home Assistant, чтобы вы могли выборочно разрешить их в GigaEdge.</p></div>
      <div className="button-row"><Button label="Обновить" icon="pi pi-refresh" severity="secondary" outlined onClick={() => void load()} loading={busy === "load"} disabled={!config.hasToken || busy !== null} /><Button label="Сохранить словарь" icon="pi pi-check" onClick={() => void save()} loading={busy === "save"} disabled={!catalog || busy !== null} /></div>
    </section>

    {!config.hasToken && <Message severity="info" text="Сохраните адрес и токен Home Assistant в настройках, чтобы загрузить каталог устройств и MCP-действий." />}
    {error && <Message severity="error" text={error} role="alert" />}
    {catalog && <Message severity="info" text="Доступ выключен по умолчанию. Переключатель комнаты разрешает или скрывает все её текущие устройства; вновь появившиеся устройства остаются скрыты. Скрытые объекты удаляются из контекста модели и защищены от прямых MCP-вызовов." />}

    {catalog && <>
      <section className="metric-grid catalog-metrics" aria-label="Сводка MCP">
        <div className="metric"><span>Устройства</span><strong>{catalog.devices.filter((device) => device.allowed).length} / {catalog.devices.length}</strong><small>разрешено LLM</small></div>
        <div className="metric"><span>Комнаты</span><strong>{catalog.areas.filter((area) => area.allowed).length} / {catalog.areas.length}</strong><small>разрешены целиком</small></div>
        <div className="metric"><span>Действия</span><strong>{catalog.tools.length}</strong><small>MCP tools/list</small></div>
        <div className="metric"><span>MCP Server</span><strong>{catalog.serverName}</strong><small>{catalog.serverVersion} · {catalog.protocolVersion}</small></div>
      </section>

      <section className="surface-panel catalog-section">
        <div className="panel-heading"><div><span className="section-label">Доступ LLM</span><h2>Устройства и их состояние</h2></div><span className="catalog-count">{devices.length} / {catalog.devices.length}</span></div>
        <InputText value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Поиск по имени, entity ID, комнате или синониму" aria-label="Поиск устройств" />
        <div className="catalog-list">
          {devices.map((device) => <details className={`catalog-item ${device.allowed ? "access-allowed" : ""}`} key={device.id}>
            <summary><div><strong>{device.name}</strong><small>{device.id}</small></div><span className="catalog-meta">{device.area || "Без комнаты"} · {device.domain}</span><div className="catalog-access" onClick={(event) => event.stopPropagation()}><span className={`entity-state state-${device.state}`}>{device.state}</span><span className={`access-label ${device.allowed ? "allowed" : ""}`}>{device.allowed ? "Разрешено" : "Скрыто"}</span><InputSwitch checked={device.allowed} onChange={() => toggleDevice(device)} disabled={busy !== null} aria-label={`${device.allowed ? "Скрыть" : "Разрешить"} устройство ${device.name}`} /></div></summary>
            <div className="catalog-details">
              {aliasFields("device", device.name)}
              <div className="device-actions"><span>Доступные действия</span><div>{availableActions(device).length > 0 ? availableActions(device).map((action) => <code key={action}>{action}</code>) : <small>Специальных действий для домена {device.domain} нет</small>}</div></div>
              <details className="technical-details"><summary>Атрибуты и состояние</summary><pre>{JSON.stringify({ state: device.state, attributes: device.attributes }, null, 2)}</pre></details>
            </div>
          </details>)}
          {devices.length === 0 && <p className="muted">Устройства не найдены. Проверьте фильтр и настройку Expose в Home Assistant.</p>}
        </div>
      </section>

      <section className="surface-panel catalog-section">
        <div className="panel-heading"><div><span className="section-label">Доступ по комнатам</span><h2>Комнаты</h2></div><i className="pi pi-map-marker" aria-hidden="true" /></div>
        <div className="area-grid">{catalog.areas.map((area) => <div className={`area-card ${area.allowed ? "access-allowed" : ""}`} key={area.name}><div className="area-heading"><div><strong>{area.name}</strong><small>Разрешено: {area.allowedDeviceCount} из {area.deviceCount}</small></div><div className="area-access"><span className={`access-label ${area.allowed ? "allowed" : ""}`}>{area.allowed ? "Вся комната" : area.allowedDeviceCount > 0 ? "Частично" : "Скрыта"}</span><InputSwitch checked={area.allowed} onChange={() => toggleArea(area)} disabled={busy !== null} aria-label={`${area.allowed ? "Скрыть" : "Разрешить"} комнату ${area.name}`} /></div></div>{aliasFields("room", area.name)}</div>)}</div>
        {catalog.areas.length === 0 && <p className="muted">В контексте нет устройств с назначенными комнатами.</p>}
      </section>

      <section className="surface-panel catalog-section">
        <div className="panel-heading"><div><span className="section-label">tools/list</span><h2>MCP-действия и параметры</h2></div><i className="pi pi-wrench" aria-hidden="true" /></div>
        <p className="muted">Синоним действия добавляется в описание соответствующего MCP-инструмента, чтобы модель могла связать его с русской формулировкой команды.</p>
        <div className="catalog-list">{catalog.tools.map((tool) => <details className="catalog-item tool-item" key={tool.name}>
          <summary><div><strong>{tool.name}</strong><small>{tool.description || "Описание отсутствует"}</small></div><i className="pi pi-chevron-down" aria-hidden="true" /></summary>
          <div className="catalog-details">{aliasFields("action", tool.name)}<details className="technical-details"><summary>Схема аргументов JSON</summary><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details></div>
        </details>)}</div>
      </section>

      <section className="surface-panel catalog-section">
        <div className="panel-heading"><div><span className="section-label">Сырые данные</span><h2>Ответ GetLiveContext</h2></div><small>{new Date(catalog.fetchedAt).toLocaleString("ru-RU")}</small></div>
        <details className="technical-details raw-context"><summary>Показать MCP-контекст</summary><pre>{catalog.context || "Контекст пуст"}</pre></details>
      </section>
    </>}
  </div>;
}
