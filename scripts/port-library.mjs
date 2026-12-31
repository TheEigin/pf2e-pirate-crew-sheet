import { MODULE_ID, SETTINGS } from "./constants.mjs";
import {
  builtinPort,
  builtinPortKeys,
  builtinPorts,
  builtinRegions
} from "./content/registry.mjs";
import {
  CARGO_KEYS,
  MARKET_PROFILE_KEYS,
  SETTLEMENT_SIZE_KEYS
} from "./data/settlements.mjs";
import { readCrew, writeCrew } from "./crew.mjs";
import { normalizeSecretPort, updateSecrets } from "./secrets.mjs";
import { setting } from "./settings.mjs";

const SCHEMA = "sns-ports";
export const CUSTOM_REGION = "custom";

const locz = (key) => game.i18n.localize(`PCS.${key}`);
const loc = (key, data) => game.i18n.format(`PCS.${key}`, data ?? {});

function builtinKeys() {
  return new Set(builtinPortKeys());
}

/** Описание порта для каталога/экспорта; рынок включается только явно. */
function sanitizePort(raw = {}, fallbackKey = "", { includeSecrets = false } = {}) {
  const size = SETTLEMENT_SIZE_KEYS.includes(raw.size) ? raw.size : "smallTown";
  const marketSize = SETTLEMENT_SIZE_KEYS.includes(raw.marketSize) ? raw.marketSize : undefined;
  const profile = MARKET_PROFILE_KEYS.includes(raw.profile) ? raw.profile : "merchant";
  const name = String(raw.name || "").trim() || locz("Ports.NewPort");
  const key = String(raw.key || fallbackKey || foundry.utils.randomID()).replace(/[^\w-]+/g, "-");
  const list = (value) =>
    Array.isArray(value) ? [...new Set(value.filter((k) => CARGO_KEYS.includes(k)))] : [];
  const port = {
    key,
    name,
    size,
    profile
  };
  if (marketSize) port.marketSize = marketSize;
  const region = String(raw.region ?? "").trim();
  if (region) port.region = region.replace(/[^\w-]+/g, "-");
  const journalUuid = String(raw.journalUuid ?? "").trim();
  if (journalUuid) port.journalUuid = journalUuid;
  for (const field of ["level", "traits", "blurb", "government", "population", "languages", "religions", "threats", "other", "npcs"]) {
    const value = String(raw[field] ?? "").trim();
    if (value) port[field] = value;
  }
  if (includeSecrets) {
    const demand = list(raw.demand);
    port.demand = demand;
    port.glut = list(raw.glut).filter((k) => !demand.includes(k));
    port.notes = String(raw.notes ?? "").slice(0, 4000);
  }
  return port;
}

export function defaultRegions() {
  return [...builtinRegions(), CUSTOM_REGION].map((id) => ({ id, label: "" }));
}

export function defaultRegionLabel(id) {
  const key = `PCS.PortRegion.${id}`;
  const label = game.i18n.localize(key);
  return label && label !== key ? label : id;
}

export function readCatalogConfig() {
  const stored = setting(SETTINGS.portCatalog);
  let raw = stored;
  if (typeof stored === "string") {
    try {
      raw = JSON.parse(stored || "{}");
    } catch {
      raw = {};
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) raw = {};
  const byId = new Map(defaultRegions().map((row) => [row.id, { ...row }]));
  for (const row of raw.regions ?? []) {
    const id = String(row?.id || "").replace(/[^\w-]+/g, "-");
    if (!id) continue;
    const label = String(row.label ?? "").trim();
    if (byId.has(id)) byId.get(id).label = label;
    else byId.set(id, { id, label: label || id });
  }
  if (!byId.has(CUSTOM_REGION)) byId.set(CUSTOM_REGION, { id: CUSTOM_REGION, label: "" });
  const ordered = [];
  const seen = new Set();
  for (const row of raw.regions ?? []) {
    const id = String(row?.id || "").replace(/[^\w-]+/g, "-");
    if (!id || seen.has(id) || !byId.has(id)) continue;
    ordered.push(byId.get(id));
    seen.add(id);
  }
  for (const row of byId.values()) {
    if (seen.has(row.id)) continue;
    ordered.push(row);
    seen.add(row.id);
  }
  const portRegions = {};
  for (const [key, region] of Object.entries(raw.portRegions ?? {})) {
    const id = String(region || "").replace(/[^\w-]+/g, "-");
    if (key && id) portRegions[key] = id;
  }
  return {
    hiddenPorts: [...new Set((raw.hiddenPorts ?? []).map(String).filter(Boolean))],
    hiddenRegions: [...new Set((raw.hiddenRegions ?? []).map(String).filter(Boolean))],
    regions: ordered,
    portRegions
  };
}

export function isCoreRegion(id) {
  return builtinRegions().includes(id) || id === CUSTOM_REGION;
}

export async function setCatalogConfig(config) {
  await game.settings.set(MODULE_ID, SETTINGS.portCatalog, JSON.stringify(config));
}

export function regionLabel(id, config = readCatalogConfig()) {
  const row = config.regions.find((r) => r.id === id);
  if (row?.label) return row.label;
  return defaultRegionLabel(id);
}

export function catalogRegionOptions(config = readCatalogConfig()) {
  return config.regions
    .filter((row) => !config.hiddenRegions.includes(row.id))
    .map((row) => ({ value: row.id, label: regionLabel(row.id, config) }));
}

function resolveRegion(entry, config) {
  return (
    config.portRegions[entry.key] ||
    entry.region ||
    CUSTOM_REGION
  );
}

export function worldPortLibrary() {
  const stored = setting(SETTINGS.portLibrary);
  const list = Array.isArray(stored)
    ? stored
    : typeof stored === "string"
      ? (() => {
          try {
            return JSON.parse(stored || "[]");
          } catch {
            return [];
          }
        })()
      : [];
  return list.map((p) => sanitizePort(p));
}

export async function setWorldPortLibrary(ports) {
  await game.settings.set(
    MODULE_ID,
    SETTINGS.portLibrary,
    JSON.stringify(ports.map((p) => sanitizePort(p)))
  );
}

/** Убирает старые секретные поля из сохранённой библиотеки мира. */
export async function sanitizeWorldPortLibrary() {
  if (!game.user?.isGM) return false;
  const stored = setting(SETTINGS.portLibrary);
  let raw = stored;
  if (typeof stored === "string") {
    try {
      raw = JSON.parse(stored || "[]");
    } catch {
      raw = [];
    }
  }
  if (!Array.isArray(raw)) raw = [];
  const clean = raw.map((p) => sanitizePort(p));
  if (JSON.stringify(raw) === JSON.stringify(clean)) return false;
  await setWorldPortLibrary(clean);
  return true;
}

/**
 * Один список заготовок: встроенные гавани плюс свои, без дубля
 * «каталог мира» внизу. Одинаковый ключ не показывается дважды.
 */
export function allCatalogPorts() {
  const config = readCatalogConfig();
  const hidden = new Set(config.hiddenPorts);
  const byKey = new Map();

  for (const entry of builtinPorts()) {
    if (hidden.has(entry.key)) continue;
    byKey.set(entry.key, {
      ...entry,
      name: locz(`Port.${entry.key}.Name`),
      builtin: true
    });
  }

  for (const extra of worldPortLibrary()) {
    if (hidden.has(extra.key)) continue;
    const existing = byKey.get(extra.key);
    if (existing) {
      if (extra.region) existing.region = extra.region;
      if (extra.journalUuid) existing.journalUuid = extra.journalUuid;
      existing.inLibrary = true;
      continue;
    }
    byKey.set(extra.key, { ...extra, builtin: false });
  }

  return [...byKey.values()].map((entry) => ({
    ...entry,
    region: resolveRegion(entry, config)
  }));
}

export function catalogPort(key) {
  if (!key) return null;
  const builtin = builtinPort(key);
  if (builtin) return { ...builtin, name: locz(`Port.${builtin.key}.Name`), builtin: true };
  return worldPortLibrary().find((p) => p.key === key) ?? null;
}

export function portsFromCrew(crew, secrets = null) {
  const config = readCatalogConfig();
  return Object.values(crew.settlements ?? {}).map((port) => {
    const key = port.catalogKey || port.id;
    const sec = secrets?.ports?.[port.id] ?? {};
    return sanitizePort(
      {
        key,
        name: port.name,
        size: port.size,
        marketSize: port.marketSize,
        profile: port.profile,
        demand: sec.demand,
        glut: sec.glut,
        notes: sec.notes,
        journalUuid: port.journalUuid,
        region: port.region || config.portRegions[key] || "",
        level: port.level,
        traits: port.traits,
        blurb: port.blurb,
        government: port.government,
        population: port.population,
        languages: port.languages,
        religions: port.religions,
        threats: port.threats,
        other: port.other,
        npcs: port.npcs
      },
      key,
      { includeSecrets: true }
    );
  });
}

function catalogSnapshot(config = readCatalogConfig()) {
  return config.regions.map((row) => ({
    id: row.id,
    label: row.label || regionLabel(row.id, config)
  }));
}

export function exportPayload(ports) {
  const config = readCatalogConfig();
  return {
    type: SCHEMA,
    version: 2,
    module: MODULE_ID,
    regions: catalogSnapshot(config),
    ports: ports.map((p) => {
      const port = sanitizePort(p, "", { includeSecrets: true });
      if (port.region) port.regionLabel = regionLabel(port.region, config);
      return port;
    })
  };
}

export function parsePortFile(text) {
  const data = typeof text === "string" ? JSON.parse(text) : text;
  const list = Array.isArray(data) ? data : data?.ports;
  if (!Array.isArray(list) || !list.length) throw new Error(locz("Ports.ImportEmpty"));
  return {
    ports: list.map((p, i) => sanitizePort(p, `import-${i}`, { includeSecrets: true })),
    regions: Array.isArray(data?.regions) ? data.regions : []
  };
}

export async function mergeImportedCatalog({ ports = [], regions = [] } = {}) {
  const config = readCatalogConfig();
  const byId = new Map(config.regions.map((row) => [row.id, { ...row }]));
  for (const row of regions) {
    const id = String(row?.id || "").replace(/[^\w-]+/g, "-");
    if (!id) continue;
    const label = String(row.label ?? "").trim();
    if (byId.has(id)) {
      if (label) byId.get(id).label = label;
    } else {
      byId.set(id, { id, label: label || id });
    }
  }
  config.regions = [...byId.values()];
  for (const port of ports) {
    if (port.key && port.region) config.portRegions[port.key] = port.region;
  }
  await setCatalogConfig(config);
}

async function pickJsonFile() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.click();
  });
}

export function downloadPorts(ports, filename = "sns-ports.json") {
  const payload = exportPayload(ports);
  saveDataToFile(JSON.stringify(payload, null, 2), "text/json", filename);
  ui.notifications.info(
    loc("Ports.Exported", { count: payload.ports.length, regions: payload.regions.length })
  );
}

export async function importPortFile() {
  const file = await pickJsonFile();
  if (!file) return null;
  const text = await file.text();
  const parsed = parsePortFile(text);
  await mergeImportedCatalog(parsed);
  return parsed.ports;
}

export async function addPortsToCrew(party, ports, { moorFirst = false } = {}) {
  if (!game.user?.isGM) throw new Error(locz("Warning.GMOnly"));
  const crew = readCrew(party);
  const settlements = foundry.utils.deepClone(crew.settlements ?? {});
  const secretPorts = {};
  let added = 0;
  let firstId = null;

  for (const port of ports) {
    const exists = Object.values(settlements).some(
      (p) => p.catalogKey === port.key || p.name === port.name
    );
    if (exists) continue;
    const id = foundry.utils.randomID();
    const publicPort = {
      id,
      name: port.name,
      size: port.size,
      profile: port.profile,
      playerNotes: "",
      journalUuid: port.journalUuid || "",
      region: port.region || "",
      gained: 0,
      locked: false,
      catalogKey: port.key,
      level: port.level ?? "",
      traits: port.traits ?? "",
      blurb: port.blurb ?? "",
      government: port.government ?? "",
      population: port.population ?? "",
      languages: port.languages ?? "",
      religions: port.religions ?? "",
      threats: port.threats ?? "",
      other: port.other ?? "",
      npcs: port.npcs ?? ""
    };
    if (port.marketSize) publicPort.marketSize = port.marketSize;
    settlements[id] = publicPort;
    secretPorts[id] = normalizeSecretPort({
      demand: port.demand ?? [],
      glut: port.glut ?? [],
      notes: port.notes ?? ""
    });
    firstId ??= id;
    added += 1;
  }

  if (!added) {
    ui.notifications.info(locz("Ports.ImportNone"));
    return 0;
  }

  await updateSecrets(party, (draft) => {
    for (const [id, secret] of Object.entries(secretPorts)) draft.ports[id] = secret;
  });
  const patch = { settlements };
  if (moorFirst && !crew.currentPort && firstId) patch.currentPort = firstId;
  await writeCrew(party, patch);
  ui.notifications.info(loc("Ports.Imported", { count: added }));
  return added;
}

export async function savePortsToWorldLibrary(ports) {
  const config = readCatalogConfig();
  const current = worldPortLibrary();
  const have = new Set(current.map((p) => p.key));
  const extra = [];
  for (const port of ports) {
    const next = sanitizePort(port);
    if (next.region) config.portRegions[next.key] = next.region;
    if (builtinKeys().has(next.key)) continue;
    if (have.has(next.key)) continue;
    have.add(next.key);
    extra.push(next);
  }
  await setCatalogConfig(config);
  if (!extra.length) {
    ui.notifications.info(locz("Ports.LibraryNone"));
    return 0;
  }
  await setWorldPortLibrary([...current, ...extra]);
  ui.notifications.info(loc("Ports.LibrarySaved", { count: extra.length }));
  return extra.length;
}

export async function removePortFromWorldLibrary(key) {
  const id = String(key ?? "");
  if (!id) return 0;
  const current = worldPortLibrary();
  const removed = current.find((p) => p.key === id);
  const next = current.filter((p) => p.key !== id);
  if (next.length === current.length) return 0;
  await setWorldPortLibrary(next);
  ui.notifications.info(loc("Ports.LibraryRemoved", { name: removed?.name || id }));
  return 1;
}

/** Убирает заготовку из каталога: свою удаляет, встроенную прячет. */
export async function hideCatalogPort(key) {
  const id = String(key ?? "");
  if (!id) return false;
  if (!builtinKeys().has(id)) await removePortFromWorldLibrary(id);
  const config = readCatalogConfig();
  if (!config.hiddenPorts.includes(id)) {
    config.hiddenPorts.push(id);
    await setCatalogConfig(config);
  }
  return true;
}

export async function setRegionLabel(id, label) {
  const regionId = String(id ?? "").replace(/[^\w-]+/g, "-");
  if (!regionId) return false;
  const config = readCatalogConfig();
  const row = config.regions.find((r) => r.id === regionId);
  if (!row) return false;
  row.label = String(label ?? "").trim();
  await setCatalogConfig(config);
  return true;
}

export async function setPortRegion(key, region) {
  const id = String(key ?? "");
  const next = String(region ?? "").replace(/[^\w-]+/g, "-");
  if (!id || !next) return;
  const config = readCatalogConfig();
  config.portRegions[id] = next;
  await setCatalogConfig(config);
}

export async function setRegionHidden(id, hidden) {
  const config = readCatalogConfig();
  const set = new Set(config.hiddenRegions);
  if (hidden) set.add(id);
  else set.delete(id);
  config.hiddenRegions = [...set];
  await setCatalogConfig(config);
}

export async function setHideBuiltinCatalog() {
  return false;
}

function slugRegion(name) {
  const slug = String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || `region-${foundry.utils.randomID(6)}`;
}

export async function addCatalogRegion(name) {
  const label = String(name ?? "").trim();
  if (!label) return null;
  const config = readCatalogConfig();
  let id = slugRegion(label);
  if (config.regions.some((row) => row.id === id)) id = `${id}-${foundry.utils.randomID(4)}`;
  config.regions.push({ id, label });
  await setCatalogConfig(config);
  ui.notifications.info(loc("Ports.RegionAdded", { name: label }));
  return id;
}

export async function removeCatalogRegion(id) {
  const regionId = String(id ?? "").replace(/[^\w-]+/g, "-");
  if (!regionId || isCoreRegion(regionId)) return false;
  const config = readCatalogConfig();
  if (!config.regions.some((row) => row.id === regionId)) return false;
  config.regions = config.regions.filter((row) => row.id !== regionId);
  config.hiddenRegions = config.hiddenRegions.filter((item) => item !== regionId);
  for (const [key, region] of Object.entries(config.portRegions)) {
    if (region === regionId) config.portRegions[key] = CUSTOM_REGION;
  }
  await setCatalogConfig(config);
  return true;
}

export async function moveCatalogPort(key, regionId, party = null) {
  const id = String(key ?? "");
  const next = String(regionId ?? "").replace(/[^\w-]+/g, "-");
  if (!id || !next) return false;
  const config = readCatalogConfig();
  if (!config.regions.some((row) => row.id === next)) return false;
  if (config.portRegions[id] === next) return false;
  config.portRegions[id] = next;
  await setCatalogConfig(config);
  const library = worldPortLibrary();
  const extra = library.find((p) => p.key === id);
  if (extra) {
    extra.region = next;
    await setWorldPortLibrary(library);
  }
  if (party) {
    const crew = readCrew(party);
    const settlements = {};
    for (const [portId, port] of Object.entries(crew.settlements ?? {})) {
      if (port.catalogKey === id) settlements[portId] = { region: next };
    }
    if (Object.keys(settlements).length) await writeCrew(party, { settlements });
  }
  return true;
}

export async function reorderRegions(fromId, beforeId) {
  const from = String(fromId ?? "");
  const before = String(beforeId ?? "");
  if (!from || !before || from === before) return false;
  const config = readCatalogConfig();
  const fromIndex = config.regions.findIndex((row) => row.id === from);
  const beforeIndex = config.regions.findIndex((row) => row.id === before);
  if (fromIndex < 0 || beforeIndex < 0) return false;
  const [row] = config.regions.splice(fromIndex, 1);
  const insertAt = config.regions.findIndex((item) => item.id === before);
  if (insertAt < 0) config.regions.push(row);
  else config.regions.splice(insertAt, 0, row);
  await setCatalogConfig(config);
  return true;
}

export async function restoreHiddenPorts() {
  const config = readCatalogConfig();
  if (!config.hiddenPorts.length) return false;
  config.hiddenPorts = [];
  await setCatalogConfig(config);
  return true;
}

export async function restoreHiddenRegions() {
  const config = readCatalogConfig();
  if (!config.hiddenRegions.length) return false;
  config.hiddenRegions = [];
  await setCatalogConfig(config);
  return true;
}
