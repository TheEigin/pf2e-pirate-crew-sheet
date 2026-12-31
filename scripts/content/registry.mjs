const PACKS = new Map();
let runtimePackId = null;

const EMPTY_PACK = {
  id: "none",
  label: "None",
  ports: [],
  regions: [],
  impositions: []
};

function asList(value) {
  return Array.isArray(value) ? value : [];
}

function normalizePack(raw = {}) {
  const id = String(raw.id ?? "").trim();
  if (!id || id === "none") return null;
  return {
    id,
    label: String(raw.label ?? id),
    ports: asList(raw.ports).filter((row) => row && typeof row === "object" && row.key),
    regions: asList(raw.regions).map(String).filter(Boolean),
    impositions: asList(raw.impositions).filter((row) => row && typeof row === "object" && row.key)
  };
}

export function registerContentPack(pack) {
  const next = normalizePack(pack);
  if (!next) return false;
  PACKS.set(next.id, next);
  return true;
}

export function activateContentPack(id) {
  const key = String(id ?? "").trim();
  if (!key || key === "none" || PACKS.has(key)) {
    runtimePackId = key || "none";
    return true;
  }
  return false;
}

export function listContentPacks() {
  return [...PACKS.values()].map((pack) => ({ id: pack.id, label: pack.label }));
}

export function activeContentPackId() {
  if (runtimePackId === "none") return "none";
  if (runtimePackId && PACKS.has(runtimePackId)) return runtimePackId;
  return "none";
}

export function activeContentPack() {
  const id = activeContentPackId();
  if (id === "none") return EMPTY_PACK;
  return PACKS.get(id) ?? EMPTY_PACK;
}

export function builtinPorts() {
  return activeContentPack().ports;
}

export function builtinPortKeys() {
  return builtinPorts().map((port) => port.key);
}

export function builtinRegions() {
  return activeContentPack().regions;
}

export function builtinImpositions() {
  return activeContentPack().impositions;
}

export function builtinPort(key) {
  if (!key) return null;
  return builtinPorts().find((port) => port.key === key) ?? null;
}

export function builtinImposition(key) {
  if (!key) return null;
  return builtinImpositions().find((row) => row.key === key) ?? null;
}

export const contentApi = {
  registerPack: registerContentPack,
  activate: activateContentPack,
  list: listContentPacks,
  active: activeContentPack
};
