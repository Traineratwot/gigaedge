import { useCallback, useEffect, useState } from "react";
import { Button } from "primereact/button";
import { InputText } from "primereact/inputtext";
import { Message } from "primereact/message";
import type { AssistantAlias, AssistantAliasKind, HaDevice, McpCatalog, PublicAppConfig } from "../../shared/types";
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

export default function CatalogView({ config, notify }: CatalogProps) {
  const [catalog, setCatalog] = useState<McpCatalog | null>(null);
  const [drafts, setDrafts] = useState<Record<string, AliasDraft>>({});
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<"load" | "save" | null>(null);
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

  const normalizedFilter = filter.toLocaleLowerCase("ru-RU").trim();
  const devices = catalog?.devices.filter((device) => !normalizedFilter || [device.name, device.id, device.area, device.domain, draft("device", device.name).name, draft("device", device.name).aliases]
    .some((value) => value.toLocaleLowerCase("ru-RU").includes(normalizedFilter))) ?? [];

  return <div className="page-stack catalog-page">
    <section className="settings-intro">
      <div><span className="section-label">Каталог Home Assistant</span><h1>Дом и MCP</h1><p>Здесь видны только устройства из Live Context и инструменты, реально доступные модели. Локальные имена и синонимы передаются ассистенту через MCP и не переименовывают объекты в Home Assistant.</p></div>
      <div className="button-row"><Button label="Обновить" icon="pi pi-refresh" severity="secondary" outlined onClick={() => void load()} loading={busy === "load"} disabled={!config.hasToken || busy !== null} /><Button label="Сохранить словарь" icon="pi pi-check" onClick={() => void save()} loading={busy === "save"} disabled={!catalog || busy !== null} /></div>
    </section>

    {!config.hasToken && <Message severity="info" text="Сохраните адрес и токен Home Assistant в настройках, чтобы загрузить каталог устройств и MCP-действий." />}
    {error && <Message severity="error" text={error} role="alert" />}

    {catalog && <>
      <section className="metric-grid catalog-metrics" aria-label="Сводка MCP">
        <div className="metric"><span>Устройства</span><strong>{catalog.devices.length}</strong><small>в Live Context</small></div>
        <div className="metric"><span>Комнаты</span><strong>{catalog.areas.length}</strong><small>из контекста устройств</small></div>
        <div className="metric"><span>Действия</span><strong>{catalog.tools.length}</strong><small>MCP tools/list</small></div>
        <div className="metric"><span>MCP Server</span><strong>{catalog.serverName}</strong><small>{catalog.serverVersion} · {catalog.protocolVersion}</small></div>
      </section>

      <section className="surface-panel catalog-section">
        <div className="panel-heading"><div><span className="section-label">Live Context</span><h2>Устройства и их состояние</h2></div><span className="catalog-count">{devices.length} / {catalog.devices.length}</span></div>
        <InputText value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Поиск по имени, entity ID, комнате или синониму" aria-label="Поиск устройств" />
        <div className="catalog-list">
          {devices.map((device) => <details className="catalog-item" key={device.id}>
            <summary><div><strong>{device.name}</strong><small>{device.id}</small></div><span className="catalog-meta">{device.area || "Без комнаты"} · {device.domain}</span><span className={`entity-state state-${device.state}`}>{device.state}</span></summary>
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
        <div className="panel-heading"><div><span className="section-label">Локальный словарь</span><h2>Комнаты</h2></div><i className="pi pi-map-marker" aria-hidden="true" /></div>
        <div className="area-grid">{catalog.areas.map((area) => <div className="area-card" key={area.name}><div><strong>{area.name}</strong><small>Устройств: {area.deviceCount}</small></div>{aliasFields("room", area.name)}</div>)}</div>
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
