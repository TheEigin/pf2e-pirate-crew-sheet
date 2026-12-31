import { MODULE_ID, SETTINGS } from "../constants.mjs";
import { builtinImposition, builtinImpositions } from "../content/registry.mjs";
import { setting } from "../settings.mjs";

/** Максимум дурной славы, добываемой в одном поселении между порогами. */
export const SETTLEMENT_CAP = 5;

/** Открытые категории притязаний при текущей дурной славе. */
export function reachedReputationGroups(infamy) {
  return impositionGroups().filter((group) => infamy >= (Number(group.infamy) || 0));
}

/** Ключ высшей открытой категории либо null. */
export function currentTitle(infamy) {
  return reachedReputationGroups(infamy).at(-1)?.key ?? null;
}

/** Подпись титула для шапки листа. */
export function currentTitleLabel(infamy) {
  const group = reachedReputationGroups(infamy).at(-1);
  if (group) return impositionGroupName(group);
  return game.i18n.localize("PCS.Threshold.none");
}

/** Верх шкалы титулов: последняя категория ведущего либо 0. */
export function infamyTrack() {
  const last = impositionGroups().at(-1);
  const track = Number(last?.infamy);
  return Number.isFinite(track) && track > 0 ? track : 0;
}

function clampSlots(value) {
  return Math.max(0, Math.min(10, Math.trunc(Number(value) || 0)));
}

function groupSlots(raw, stock) {
  const hasField = raw != null && Object.prototype.hasOwnProperty.call(raw, "favoredSlots");
  if (hasField) return clampSlots(raw.favoredSlots);
  if (stock?.favoredSlots != null) return clampSlots(stock.favoredSlots);
  return 0;
}

function groupFavoredBonus(raw, stock, slots) {
  const hasField = raw != null && Object.prototype.hasOwnProperty.call(raw, "favoredBonus");
  if (hasField) return clampBonus(raw.favoredBonus);
  if (stock?.favoredBonus != null) return clampBonus(stock.favoredBonus);
  return slots > 0 ? 1 : 0;
}

/** Сколько излюбленных портов команда вправе назначить. */
export function favoredPortSlots(infamy) {
  return reachedReputationGroups(infamy).reduce(
    (max, group) => Math.max(max, clampSlots(group.favoredSlots)),
    0
  );
}

/** Базовый бонус к байкам в самом новом излюбленном порту. */
export function favoredPortBaseBonus(infamy) {
  return reachedReputationGroups(infamy).reduce(
    (max, group) => Math.max(max, clampBonus(group.favoredBonus)),
    0
  );
}

/**
 * Бонус к проверке дурной славы в излюбленном порту.
 * Самый новый порт даёт базовый бонус, ранее выбранные — на 1 больше за каждый слот.
 */
export function favoredPortBonus(infamy, portIndex) {
  const slots = favoredPortSlots(infamy);
  const base = favoredPortBaseBonus(infamy);
  if (portIndex < 0 || portIndex >= slots || !base) return 0;
  return base + (slots - 1 - portIndex);
}

/** Свои услуги без пиратского порога — всегда доступны. */
export const CUSTOM_TIER = "custom";

export const IMPOSITION_ICONS = [
  "fa-anchor",
  "fa-arrow-down-to-line",
  "fa-arrows-turn-to-dots",
  "fa-cloud-bolt",
  "fa-coins",
  "fa-crosshairs",
  "fa-dice-d20",
  "fa-dragon",
  "fa-fish-fins",
  "fa-flag",
  "fa-gauge-high",
  "fa-handshake",
  "fa-hands-holding",
  "fa-heart-pulse",
  "fa-hurricane",
  "fa-person-falling",
  "fa-sack-dollar",
  "fa-scroll",
  "fa-ship",
  "fa-skull",
  "fa-tornado",
  "fa-wand-sparkles",
  "fa-water",
  "fa-wind"
];

/** Встроенные притязания активного контент-пакета. */
export function builtinImpositionList() {
  return builtinImpositions();
}

/** Цена притязания с учётом скидок за открытые категории. */
export function impositionCost(imposition, infamy) {
  const cost = Math.max(0, Math.trunc(Number(imposition.cost) || 0));
  const halved = impositionGroups().some(
    (group) => infamy >= (Number(group.infamy) || 0) && group.halves === imposition.tier
  );
  return halved ? Math.floor(cost / 2) : cost;
}

/** Доступно ли притязание при текущей дурной славе. */
export function impositionUnlocked(imposition, infamy) {
  const need = Number(imposition.unlock);
  if (Number.isFinite(need)) return infamy >= need;
  const group = impositionGroups().find((row) => row.key === imposition.tier);
  if (group) return infamy >= (Number(group.infamy) || 0);
  if (imposition.tier === CUSTOM_TIER) return true;
  return false;
}

function shipLevelValue(level) {
  return Math.max(1, Math.trunc(Number(level) || 1));
}

/**
 * Владение заклинаниями как у типичного кастера PF2e:
 * обученный +2 (1), эксперт +4 (7), мастер +6 (15), легенда +8 (19).
 */
export function shipSpellProficiency(level) {
  const lvl = shipLevelValue(level);
  if (lvl >= 19) return 8;
  if (lvl >= 15) return 6;
  if (lvl >= 7) return 4;
  return 2;
}

/** Ранг текущего титула: число уже открытых категорий. */
export function infamyRank(infamy) {
  return reachedReputationGroups(infamy).length;
}

/** КС заклинаний: 10 + владение + уровень корабля + ранг репутации. */
export function shipSpellDC(level, infamy = 0) {
  const lvl = shipLevelValue(level);
  return 10 + shipSpellProficiency(lvl) + lvl + infamyRank(infamy);
}

/** Модификатор атаки заклинания: владение + уровень корабля + ранг репутации. */
export function shipSpellAttackMod(level, infamy = 0) {
  const lvl = shipLevelValue(level);
  return shipSpellProficiency(lvl) + lvl + infamyRank(infamy);
}

const SPELL_PACK = "pf2e.spells-srd";
const SPELL_SLUG_RE = /\{([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\}/g;

let spellIndex = null;

async function loadSpellIndex() {
  if (spellIndex) return spellIndex;
  spellIndex = new Map();
  const pack = game.packs.get(SPELL_PACK);
  if (!pack) return spellIndex;
  const index = await pack.getIndex({ fields: ["system.slug"] });
  for (const entry of index) {
    const fromName = String(entry.name ?? "")
      .toLowerCase()
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const slug = entry.system?.slug ?? entry.slug ?? fromName;
    if (!slug || !entry.uuid) continue;
    spellIndex.set(slug, { uuid: entry.uuid, name: entry.name, slug });
  }
  return spellIndex;
}

function textEditor() {
  return foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
}

async function enrichMarkup(markup) {
  const editor = textEditor();
  if (!editor?.enrichHTML) return markup;
  return editor.enrichHTML(markup, { async: true, documents: true });
}

function linkForSpell(entry) {
  return `@UUID[${entry.uuid}]{${entry.name}}`;
}

export function impositionText(imposition) {
  if (imposition?.text) return imposition.text;
  if (!imposition?.key) return "";
  const path = `PCS.Imposition.${imposition.key}.Text`;
  if (game.i18n.has?.(path)) return game.i18n.localize(path);
  const localized = game.i18n.localize(path);
  return localized === path ? "" : localized;
}

/** Текст притязания с кликабельными ссылками на заклинания из компендиума. */
export async function enrichImpositionText(impositionOrKey) {
  const item =
    typeof impositionOrKey === "string"
      ? findImposition(impositionOrKey)
      : impositionOrKey;
  const index = await loadSpellIndex();
  const markup = String(impositionText(item)).replace(SPELL_SLUG_RE, (match, slug) => {
    const entry = index.get(slug);
    return entry ? linkForSpell(entry) : match.replace(/[{}]/g, "");
  });
  return enrichMarkup(markup);
}

function parseList(stored, fallback) {
  if (Array.isArray(stored)) return stored;
  if (typeof stored === "string") {
    try {
      const parsed = JSON.parse(stored || fallback);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

const IMPOSITION_SCHEMA = "sns-impositions";
const ICON_RE = /^fa(-[a-z0-9]+)+$/i;

function stockImposition(key) {
  return builtinImposition(key);
}

function normalizeIcon(raw) {
  const icon = String(raw ?? "").trim();
  return ICON_RE.test(icon) ? icon : "fa-anchor";
}

export function sanitizeImposition(raw = {}, fallbackKey = "") {
  const key = String(raw.key || fallbackKey || foundry.utils.randomID()).replace(/[^\w-]+/g, "-");
  const stock = stockImposition(key);
  const groupKeys = impositionGroups().map((row) => row.key);
  const fallbackTier = groupKeys.includes(stock?.tier)
    ? stock.tier
    : (groupKeys[0] ?? CUSTOM_TIER);
  const tier = groupKeys.includes(raw.tier) ? raw.tier : fallbackTier;
  const spells = Array.isArray(raw.spells)
    ? raw.spells.map((slug) => String(slug).trim()).filter(Boolean)
    : stock?.spells
      ? [...stock.spells]
      : [];
  const costRaw = raw.cost ?? stock?.cost ?? 0;
  const out = {
    key,
    name: String(raw.name || "").trim(),
    text: String(raw.text ?? "").trim(),
    tier,
    cost: Math.max(0, Math.trunc(Number(costRaw) || 0)),
    icon: normalizeIcon(raw.icon || stock?.icon),
    builtin: raw.builtin === true || Boolean(stock)
  };
  if (spells.length) out.spells = spells;
  return out;
}

export function defaultImpositionCatalog() {
  return builtinImpositions().map((row) => sanitizeImposition({ ...row, name: "", text: "", builtin: true }));
}

function catalogIsStored() {
  const stored = setting(SETTINGS.impositionCatalog);
  return typeof stored === "string" && stored.trim().length > 0;
}

function migratedCatalog() {
  const extra = parseList(setting(SETTINGS.customImpositions), "[]").map((row, i) =>
    sanitizeImposition({ ...row, builtin: false }, `custom-${i}`)
  );
  return [...defaultImpositionCatalog(), ...extra];
}

export function readImpositionCatalog() {
  if (!catalogIsStored()) return migratedCatalog();
  return parseList(setting(SETTINGS.impositionCatalog), "[]").map((row, i) =>
    sanitizeImposition(row, `item-${i}`)
  );
}

export async function setImpositionCatalog(list) {
  const catalog = (Array.isArray(list) ? list : []).map((row) => sanitizeImposition(row));
  await game.settings.set(MODULE_ID, SETTINGS.impositionCatalog, JSON.stringify(catalog));
  await game.settings.set(MODULE_ID, SETTINGS.customImpositions, "[]");
  return catalog;
}

export function allImpositions() {
  return readImpositionCatalog();
}

export function findImposition(key) {
  return allImpositions().find((row) => row.key === key) ?? null;
}

export function impositionName(imposition) {
  if (imposition?.name) return imposition.name;
  if (!imposition?.key) return "";
  const path = `PCS.Imposition.${imposition.key}.Name`;
  if (game.i18n.has?.(path)) return game.i18n.localize(path);
  const localized = game.i18n.localize(path);
  return localized === path ? "" : localized;
}

function clampBonus(value) {
  const n = Math.trunc(Number(value) || 0);
  return Math.max(-10, Math.min(10, n));
}

function groupBonus(raw, field, stock) {
  const hasField = raw != null && Object.prototype.hasOwnProperty.call(raw, field);
  return clampBonus(hasField ? raw[field] : (stock?.[field] ?? 0));
}

export function defaultImpositionGroups() {
  return [];
}

function sanitizeGroup(raw = {}, fallbackKey = "") {
  const key = String(raw.key || fallbackKey || foundry.utils.randomID()).replace(/[^\w-]+/g, "-");
  const stock = null;
  const infamyRaw = raw.infamy ?? 0;
  const hasHalves = raw != null && Object.prototype.hasOwnProperty.call(raw, "halves");
  const halvesRaw = hasHalves ? raw.halves : null;
  const halves = String(halvesRaw ?? "")
    .trim()
    .replace(/[^\w-]+/g, "-");
  return {
    key,
    name: String(raw.name ?? "").trim(),
    infamy: Math.max(0, Math.trunc(Number(infamyRaw) || 0)),
    halves: halves && halves !== key ? halves : null,
    saleBonus: groupBonus(raw, "saleBonus", stock),
    buyBonus: groupBonus(raw, "buyBonus", stock),
    sacrifice: groupFlag(raw, "sacrifice", stock),
    favoredSlots: groupSlots(raw, stock),
    favoredBonus: groupFavoredBonus(raw, stock, groupSlots(raw, stock))
  };
}

function groupFlag(raw, field, stock) {
  const hasField = raw != null && Object.prototype.hasOwnProperty.call(raw, field);
  if (hasField) return raw[field] === true || raw[field] === "true" || raw[field] === "on";
  return stock?.[field] === true;
}

/** Открыта ли жертва морю хотя бы одной категорией. */
export function impositionSacrificeUnlocked(infamy) {
  return impositionGroups().some(
    (group) => group.sacrifice === true && infamy >= (Number(group.infamy) || 0)
  );
}

/** Категория, которая открывает жертву морю, либо null. */
export function impositionSacrificeGroup(infamy = Infinity) {
  return (
    impositionGroups().find(
      (group) => group.sacrifice === true && infamy >= (Number(group.infamy) || 0)
    ) ??
    impositionGroups().find((group) => group.sacrifice === true) ??
    null
  );
}

function signedBonus(value) {
  const n = Math.trunc(Number(value) || 0);
  if (!n) return "";
  return n > 0 ? `+${n}` : String(n);
}

/** Короткое описание выгод категории для обзора и карточки порога. */
export function impositionGroupBenefit(group) {
  if (!group) return "";
  const parts = [
    game.i18n.format("PCS.Threshold.BenefitUnlock", { name: impositionGroupName(group) })
  ];
  if (group.halves) {
    const halved = impositionGroups().find((row) => row.key === group.halves);
    parts.push(
      game.i18n.format("PCS.Threshold.BenefitHalves", {
        name: halved ? impositionGroupName(halved) : group.halves
      })
    );
  }
  if (group.saleBonus) {
    parts.push(
      game.i18n.format("PCS.Threshold.BenefitSale", { value: signedBonus(group.saleBonus) })
    );
  }
  if (group.buyBonus) {
    parts.push(
      game.i18n.format("PCS.Threshold.BenefitBuy", { value: signedBonus(group.buyBonus) })
    );
  }
  if (group.sacrifice) parts.push(game.i18n.localize("PCS.Threshold.BenefitSacrifice"));
  if (group.favoredSlots) {
    parts.push(
      game.i18n.format("PCS.Threshold.BenefitFavored", {
        slots: group.favoredSlots,
        bonus: signedBonus(group.favoredBonus || 1)
      })
    );
  }
  return parts.join(" ");
}

/**
 * Наибольший бонус состояния среди открытых категорий.
 * kind: "sale" | "buy".
 */
export function impositionTradeBonus(infamy, kind = "sale") {
  const field = kind === "buy" ? "buyBonus" : "saleBonus";
  let best = null;
  for (const group of impositionGroups()) {
    if (infamy < (Number(group.infamy) || 0)) continue;
    const value = clampBonus(group[field]);
    if (!value) continue;
    if (!best || value > best.value) {
      best = { value, key: group.key, label: impositionGroupName(group) };
    }
  }
  return best;
}

function groupsAreStored() {
  const stored = setting(SETTINGS.impositionGroups);
  return typeof stored === "string" && stored.trim().length > 0;
}

const LEGACY_DEFAULT_GROUP_KEYS = new Set([
  "disgraceful",
  "despicable",
  "notorious",
  "loathsome",
  "vile"
]);

function isLegacyDefaultGroups(rows) {
  return (
    rows.length === LEGACY_DEFAULT_GROUP_KEYS.size &&
    rows.every((row) => LEGACY_DEFAULT_GROUP_KEYS.has(row.key) && !String(row.name ?? "").trim())
  );
}

export function readImpositionGroups() {
  const rows = groupsAreStored()
    ? parseList(setting(SETTINGS.impositionGroups), "[]")
        .map((row, i) => {
          const group = sanitizeGroup(row, `group-${i}`);
          const hasBuy = row != null && Object.prototype.hasOwnProperty.call(row, "buyBonus");
          if (!hasBuy && group.saleBonus) group.buyBonus = group.saleBonus;
          return group;
        })
        .filter((row) => row.key && row.key !== CUSTOM_TIER)
    : defaultImpositionGroups();
  if (isLegacyDefaultGroups(rows)) return [];
  return [...rows].sort((a, b) => a.infamy - b.infamy || a.key.localeCompare(b.key));
}

export async function setImpositionGroups(list) {
  const groups = (Array.isArray(list) ? list : [])
    .map((row) => sanitizeGroup(row))
    .filter((row) => row.key !== CUSTOM_TIER);
  await game.settings.set(MODULE_ID, SETTINGS.impositionGroups, JSON.stringify(groups));
  return groups;
}

export function impositionGroupName(group) {
  if (group?.name) return group.name;
  if (!group?.key) return "";
  const path = `PCS.Threshold.${group.key}.Name`;
  if (game.i18n.has?.(path)) return game.i18n.localize(path);
  const localized = game.i18n.localize(path);
  return localized === path ? group.key : localized;
}

export function impositionGroups() {
  return readImpositionGroups();
}

export async function saveImpositionGroup(data) {
  const groups = readImpositionGroups();
  const next = sanitizeGroup(data, data.key);
  if (!next.name) next.name = impositionGroupName(next) || game.i18n.localize("PCS.Imposition.NewGroup");
  const index = groups.findIndex((row) => row.key === next.key);
  if (index >= 0) groups[index] = { ...groups[index], ...next };
  else groups.push(next);
  await setImpositionGroups(groups);
  return next;
}

export async function removeImpositionGroup(key) {
  const id = String(key ?? "");
  const groups = readImpositionGroups().filter((row) => row.key !== id);
  await setImpositionGroups(groups.map((row) => (row.halves === id ? { ...row, halves: null } : row)));
  await setImpositionCatalog(readImpositionCatalog().filter((row) => row.tier !== id));
  return true;
}

export async function saveImposition(data) {
  const catalog = readImpositionCatalog();
  const next = sanitizeImposition(data, data.key);
  if (!next.name && !impositionName(next)) {
    next.name = game.i18n.localize("PCS.Imposition.NewName");
  }
  const index = catalog.findIndex((row) => row.key === next.key);
  if (index >= 0) catalog[index] = { ...catalog[index], ...next };
  else catalog.push(next);
  await setImpositionCatalog(catalog);
  return next;
}

export async function removeImposition(key) {
  const id = String(key ?? "");
  await setImpositionCatalog(readImpositionCatalog().filter((row) => row.key !== id));
  return true;
}

export async function resetImpositionCatalog() {
  return setImpositionCatalog([]);
}

function pickJsonFile() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.click();
  });
}

export function exportImpositionsPayload() {
  const impositions = readImpositionCatalog().map((row) => {
    const out = { ...row };
    if (!out.name) out.name = impositionName(row);
    if (!out.text) out.text = impositionText(row);
    return out;
  });
  return {
    type: IMPOSITION_SCHEMA,
    version: 1,
    module: MODULE_ID,
    groups: readImpositionGroups().map((row) => ({
      key: row.key,
      name: impositionGroupName(row),
      infamy: row.infamy,
      halves: row.halves,
      saleBonus: row.saleBonus,
      buyBonus: row.buyBonus,
      sacrifice: row.sacrifice === true,
      favoredSlots: row.favoredSlots,
      favoredBonus: row.favoredBonus
    })),
    impositions
  };
}

export function downloadImpositions(filename = "sns-impositions.json") {
  const payload = exportImpositionsPayload();
  saveDataToFile(JSON.stringify(payload, null, 2), "text/json", filename);
  ui.notifications.info(
    game.i18n.format("PCS.Imposition.Exported", { count: payload.impositions.length })
  );
}

export function parseImpositionFile(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(game.i18n.localize("PCS.Imposition.ImportInvalid"));
  }
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(data?.impositions)
      ? data.impositions
      : Array.isArray(data?.items)
        ? data.items
        : null;
  if (!rows) throw new Error(game.i18n.localize("PCS.Imposition.ImportInvalid"));
  const groups = Array.isArray(data?.groups)
    ? data.groups.map((row, i) => sanitizeGroup(row, `imported-group-${i}`))
    : null;
  return { groups, impositions: rows };
}

export async function importImpositionFile() {
  const file = await pickJsonFile();
  if (!file) return null;
  return parseImpositionFile(await file.text());
}

export async function importImpositionPayload(payload) {
  if (payload?.groups?.length) await setImpositionGroups(payload.groups);
  const rows = Array.isArray(payload?.impositions)
    ? payload.impositions
    : Array.isArray(payload)
      ? payload
      : [];
  return setImpositionCatalog(rows.map((row, i) => sanitizeImposition(row, `imported-${i}`)));
}
