import { CREW_FLAG, MODULE_ID, SETTINGS } from "./constants.mjs";
import { CARGO_KEYS } from "./data/settlements.mjs";
import { persistPublicCrew, readCrew } from "./crew.mjs";
import { setting } from "./settings.mjs";
import { broadcastPartyRefresh } from "./socket.mjs";

const SECRETS_FOR = "crewSecretsFor";
const SECRETS_KEY = "crewSecrets";

const emptyPortSecrets = () => ({
  notes: "",
  demand: [],
  glut: [],
  revealedDemand: [],
  revealedGlut: [],
  falseDemand: [],
  falseGlut: [],
  infamyDC: null
});

export function emptySecrets() {
  return { ports: {}, offer: null, buyOffer: null, infamyCards: {}, pendingSpends: {} };
}

function cleanCategoryList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((key) => CARGO_KEYS.includes(key)))];
}

export function normalizeSecretPort(raw = {}) {
  const demand = cleanCategoryList(raw.demand);
  const glut = cleanCategoryList(raw.glut).filter((key) => !demand.includes(key));
  const legacyOpen = raw.rumorsOpen === true;
  const legacyDemand = cleanCategoryList(raw.rumorDemand);
  const legacyGlut = cleanCategoryList(raw.rumorGlut).filter((key) => !legacyDemand.includes(key));
  const hasRevealState =
    Array.isArray(raw.revealedDemand) ||
    Array.isArray(raw.revealedGlut) ||
    Array.isArray(raw.falseDemand) ||
    Array.isArray(raw.falseGlut);
  const revealedDemand = (
    hasRevealState ? cleanCategoryList(raw.revealedDemand) : legacyOpen ? legacyDemand : []
  ).filter((key) => demand.includes(key));
  const revealedGlut = (
    hasRevealState ? cleanCategoryList(raw.revealedGlut) : legacyOpen ? legacyGlut : []
  ).filter((key) => glut.includes(key) && !revealedDemand.includes(key));
  const falseDemand = (
    hasRevealState ? cleanCategoryList(raw.falseDemand) : legacyOpen ? legacyDemand : []
  ).filter((key) => !demand.includes(key) && !revealedDemand.includes(key));
  const falseGlut = (
    hasRevealState ? cleanCategoryList(raw.falseGlut) : legacyOpen ? legacyGlut : []
  ).filter((key) => !glut.includes(key) && !revealedDemand.includes(key) && !falseDemand.includes(key));
  const dcNumber = Number(raw.infamyDC);
  return {
    notes: String(raw.notes ?? "").slice(0, 4000),
    demand,
    glut,
    revealedDemand,
    revealedGlut,
    falseDemand,
    falseGlut,
    infamyDC: Number.isFinite(dcNumber) && dcNumber > 0 ? Math.trunc(dcNumber) : null
  };
}

function normalizeOffer(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? "").trim();
  const settlementId = String(raw.settlementId ?? "").trim();
  const category = String(raw.category ?? "");
  const gold = Math.round(Number(raw.gold));
  const percent = Math.round(Number(raw.percent));
  if (!id || !settlementId || !CARGO_KEYS.includes(category)) return null;
  if (!Number.isFinite(gold) || gold < 0 || !Number.isFinite(percent) || percent < 0) return null;
  const total = Number(raw.total);
  const dc = Number(raw.dc);
  return {
    id,
    settlementId,
    category,
    gold,
    percent,
    total: Number.isFinite(total) ? total : null,
    dc: Number.isFinite(dc) ? dc : null,
    time: Number(raw.time) || Date.now()
  };
}

function normalizeInfamyCard(raw) {
  if (!raw || typeof raw !== "object") return null;
  const actorUuid = String(raw.actorUuid ?? "").trim();
  const skill = String(raw.skill ?? "").trim();
  const settlementId = String(raw.settlementId ?? "").trim();
  if (!actorUuid || !skill || !settlementId) return null;
  const dc = Number(raw.dc);
  return {
    actorUuid,
    skill,
    settlementId,
    dc: Number.isFinite(dc) ? dc : null,
    used: raw.used === true
  };
}

export function normalizeSecrets(raw = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const ports = {};
  for (const [id, value] of Object.entries(source.ports ?? {})) {
    if (!id) continue;
    ports[id] = normalizeSecretPort(value);
  }
  const infamyCards = {};
  for (const [cardId, value] of Object.entries(source.infamyCards ?? {})) {
    const card = normalizeInfamyCard(value);
    if (cardId && card) infamyCards[cardId] = card;
  }
  const pendingSpends = {};
  for (const [token, value] of Object.entries(source.pendingSpends ?? {})) {
    if (!token || !value || typeof value !== "object") continue;
    const amounts = {};
    for (const key of CARGO_KEYS) {
      const count = Math.trunc(Number(value.amounts?.[key]) || 0);
      if (count > 0) amounts[key] = count;
    }
    const cardId = value.cardId ? String(value.cardId) : null;
    if (!Object.keys(amounts).length && !cardId) continue;
    const entry = { amounts, reason: String(value.reason ?? "") };
    if (cardId) entry.cardId = cardId;
    pendingSpends[token] = entry;
  }
  return {
    ports,
    offer: normalizeOffer(source.offer),
    buyOffer: normalizeOffer(source.buyOffer),
    infamyCards,
    pendingSpends
  };
}

export function findSecretsDoc(party) {
  if (!party) return null;
  for (const doc of game.journal ?? []) {
    if (doc?.getFlag?.(MODULE_ID, SECRETS_FOR) === party.id) return doc;
  }
  return null;
}

function readStore() {
  const raw = setting(SETTINGS.crewSecrets);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function secretsFromRawFlag(raw) {
  const ports = {};
  for (const [id, port] of Object.entries(raw?.settlements ?? {})) {
    if (!id || !port || typeof port !== "object") continue;
    ports[id] = normalizeSecretPort(port);
  }
  return normalizeSecrets({
    ports,
    offer: raw?.offer,
    buyOffer: raw?.buyOffer,
    infamyCards: raw?.ledger?.infamyCards,
    pendingSpends: raw?.ledger?.pendingSpends
  });
}

function portHasMarket(port) {
  return Boolean(
    port &&
      ((Array.isArray(port.demand) && port.demand.length) ||
        (Array.isArray(port.glut) && port.glut.length) ||
        (Array.isArray(port.revealedDemand) && port.revealedDemand.length) ||
        (Array.isArray(port.revealedGlut) && port.revealedGlut.length) ||
        (Array.isArray(port.falseDemand) && port.falseDemand.length) ||
        (Array.isArray(port.falseGlut) && port.falseGlut.length) ||
        String(port.notes ?? "").trim() ||
        Number(port.infamyDC) > 0)
  );
}

function mergeSecretSources(...sources) {
  const ports = {};
  let offer = null;
  let buyOffer = null;
  let infamyCards = {};
  let pendingSpends = {};
  for (const source of sources) {
    const next = normalizeSecrets(source);
    for (const [id, port] of Object.entries(next.ports)) {
      if (!ports[id] || portHasMarket(port)) ports[id] = port;
    }
    if (next.offer) offer = next.offer;
    if (next.buyOffer) buyOffer = next.buyOffer;
    if (Object.keys(next.infamyCards).length) infamyCards = next.infamyCards;
    if (Object.keys(next.pendingSpends).length) pendingSpends = next.pendingSpends;
  }
  return normalizeSecrets({ ports, offer, buyOffer, infamyCards, pendingSpends });
}

/** Рынок портов и служебные карточки бросков. Читать может только ведущий. */
export function readSecrets(party) {
  if (!party || !game.user?.isGM) return emptySecrets();
  const stored = readStore()[party.id];
  if (stored) return normalizeSecrets(stored);
  return secretsFromRawFlag(party.getFlag(MODULE_ID, CREW_FLAG) ?? {});
}

export async function writeSecrets(party, secrets) {
  if (!party) throw new Error(game.i18n.localize("PCS.Warning.NoParty"));
  if (!game.user.isGM) throw new Error(game.i18n.localize("PCS.Warning.GMOnly"));
  const store = foundry.utils.deepClone(readStore());
  store[party.id] = normalizeSecrets(secrets);
  await game.settings.set(MODULE_ID, SETTINGS.crewSecrets, store);
  return store[party.id];
}

export async function updateSecrets(party, mutator) {
  const draft = foundry.utils.deepClone(readSecrets(party));
  const result = await mutator(draft);
  return writeSecrets(party, result ?? draft);
}

async function deleteSecretsDoc(doc) {
  if (!doc) return;
  try {
    await doc.delete();
  } catch (error) {
    console.error(`${MODULE_ID} | не удалось удалить журнал секретов`, error);
  }
}

/** Снимает рынок с флага партии и кладёт его в скрытую настройку модуля. */
export async function migratePartySecrets(party) {
  if (!game.user?.isGM || !party) return;
  const raw = party.getFlag(MODULE_ID, CREW_FLAG);
  const journal = findSecretsDoc(party);
  const journalSecrets = journal
    ? normalizeSecrets(journal.getFlag(MODULE_ID, SECRETS_KEY) ?? {})
    : emptySecrets();
  const stored = readStore()[party.id] ? normalizeSecrets(readStore()[party.id]) : emptySecrets();
  const flagSecrets = raw && typeof raw === "object" ? secretsFromRawFlag(raw) : emptySecrets();
  const merged = mergeSecretSources(stored, flagSecrets, journalSecrets);
  await writeSecrets(party, merged);
  if (raw && typeof raw === "object") {
    await persistPublicCrew(party, readCrew(party));
  }
  await deleteSecretsDoc(journal);
}

export async function migrateAllPartySecrets() {
  if (!game.user?.isGM) return;
  for (const actor of game.actors ?? []) {
    if (actor.type !== "party") continue;
    try {
      await migratePartySecrets(actor);
    } catch (error) {
      console.error(`${MODULE_ID} | не удалось спрятать рынок партии ${actor?.name}`, error);
    }
  }
  for (const doc of [...(game.journal ?? [])]) {
    if (doc?.getFlag?.(MODULE_ID, SECRETS_FOR)) await deleteSecretsDoc(doc);
  }
}

export function secretPort(secrets, id) {
  return secrets?.ports?.[id] ?? emptyPortSecrets();
}

/** Меняет рынок порта и уведомляет открытые окна. */
export async function updatePortSecrets(party, portId, patch, { refresh = true } = {}) {
  const next = await updateSecrets(party, (draft) => {
    const current = draft.ports[portId] ?? emptyPortSecrets();
    draft.ports[portId] = normalizeSecretPort({ ...current, ...(patch ?? {}) });
  });
  if (refresh) broadcastPartyRefresh(party.id);
  return next;
}

export async function removePortSecrets(party, portId, { refresh = true } = {}) {
  const next = await updateSecrets(party, (draft) => {
    delete draft.ports[portId];
  });
  if (refresh) broadcastPartyRefresh(party.id);
  return next;
}
