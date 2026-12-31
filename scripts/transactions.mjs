import { MODULE_ID, SETTINGS } from "./constants.mjs";
import {
  SETTLEMENT_CAP,
  currentTitle,
  favoredPortSlots,
  findImposition,
  impositionCost,
  impositionName,
  impositionSacrificeUnlocked,
  impositionUnlocked,
  infamyTrack,
  reachedReputationGroups
} from "./data/infamy.mjs";
import { CARGO_KEYS, saleTermsFor } from "./data/settlements.mjs";
import {
  appendLog,
  averagePartyLevel,
  canUserEditCrew,
  canUserViewParty,
  holdLimit,
  infamyCap,
  officerActors,
  persistPublicCrew,
  plunderBulk,
  plunderFitsHold,
  readCrew,
  totalPlunder,
  usedHold
} from "./crew.mjs";
import { readSecrets, writeSecrets } from "./secrets.mjs";
import {
  actorHasSkill,
  buyUnitGold,
  defaultDaringDC,
  defaultInfamyDC,
  degreeInfo,
  getStatistic,
  loc,
  locz,
  takeAnyPlunder,
  termsFor
} from "./rules.mjs";
import { createChatCard } from "./chat.mjs";
import { setting } from "./settings.mjs";
import { registerGMHandler, requestGM } from "./socket.mjs";

const SCORES = ["infamy", "disrepute", "crewDebt", "morale", "hands", "saleDCMod"];
const GM_SCORES = new Set(["crewDebt", "morale", "hands", "saleDCMod"]);

/* ----------------------------- Очередь и ошибки ---------------------------- */

const locks = new Map();

function withPartyLock(partyId, task) {
  const previous = locks.get(partyId) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  locks.set(partyId, tail);
  return previous.then(async () => {
    try {
      return await task();
    } finally {
      release();
      if (locks.get(partyId) === tail) locks.delete(partyId);
    }
  });
}

function txError(key, data = {}, level = "warn", code = null) {
  return { ok: false, error: { key, data, level, code } };
}

function partyFromPayload(payload) {
  const party = game.actors?.get?.(payload?.partyId) ?? null;
  if (!party || party.type !== "party") return null;
  return party;
}

async function actorFromUuid(uuid) {
  if (!uuid) return null;
  try {
    const doc = await fromUuid(String(uuid));
    if (!doc) return null;
    if (doc.documentName === "Actor") return doc;
    return doc.actor ?? null;
  } catch {
    return null;
  }
}

function isOfficer(party, actor) {
  if (!actor) return false;
  return officerActors(party).some((member) => member.id === actor.id);
}

function signed(value) {
  const n = Number(value) || 0;
  return n > 0 ? `+${n}` : String(n);
}

/** Новый обработчик ведущего: проверка партии, очередь на партию, ошибки. */
function transaction(action, handler) {
  registerGMHandler(action, async (payload, context) => {
    const party = partyFromPayload(payload);
    if (!party) return txError("Warning.NoParty");
    return withPartyLock(party.id, async () => {
      try {
        return await handler(payload ?? {}, { ...context, party });
      } catch (error) {
        console.error(`${MODULE_ID} | транзакция ${action} не удалась`, error);
        return txError("Warning.TransactionFailed", { action }, "error", "transaction-failed");
      }
    });
  });
}

/**
 * Пишет публичный флаг партии и скрытый рынок. При сбое второй записи
 * откатывает уже сделанную.
 */
async function persistTransaction(party, { crew, secrets, prev } = {}) {
  let secretsWritten = false;
  let crewWritten = false;
  try {
    if (secrets !== undefined) {
      await writeSecrets(party, secrets);
      secretsWritten = true;
    }
    if (crew !== undefined) {
      await persistPublicCrew(party, crew);
      crewWritten = true;
    }
  } catch (error) {
    console.error(`${MODULE_ID} | не удалось сохранить транзакцию`, error);
    try {
      if (crewWritten && prev?.crew !== undefined) await persistPublicCrew(party, prev.crew);
      if (secretsWritten && prev?.secrets !== undefined) await writeSecrets(party, prev.secrets);
    } catch (rollbackError) {
      console.error(`${MODULE_ID} | откат транзакции не удался`, rollbackError);
    }
    throw error;
  }
}

/* -------------------------------- Помощники ------------------------------- */

function applyInfamyGrant(party, crew, amount, { settlementId = null } = {}) {
  const cap = infamyCap(party);
  const settlement = settlementId ? crew.settlements?.[settlementId] : null;
  const requested = Math.max(0, Math.trunc(Number(amount) || 0));

  let allowed = requested;
  if (settlement) {
    allowed = Math.min(allowed, Math.max(0, SETTLEMENT_CAP - (Number(settlement.gained) || 0)));
  }
  if (Number.isFinite(cap)) allowed = Math.min(allowed, Math.max(0, cap - crew.infamy));
  allowed = Math.max(0, Math.trunc(Number(allowed) || 0));

  const before = crew.infamy;
  const infamy = before + allowed;
  const disrepute = Math.min(infamy, crew.disrepute + allowed);
  const crossed = reachedReputationGroups(infamy).length > reachedReputationGroups(before).length;

  if (crossed) {
    for (const entry of Object.values(crew.settlements ?? {})) {
      entry.gained = 0;
      entry.locked = false;
    }
  } else if (settlement && allowed > 0) {
    settlement.gained = (Number(settlement.gained) || 0) + allowed;
  }

  crew.infamy = infamy;
  crew.disrepute = disrepute;
  return { requested, allowed, capped: allowed < requested, crossed, infamy, before };
}

function applyDisreputeGrant(crew, amount) {
  const requested = Math.max(0, Math.trunc(Number(amount) || 0));
  const room = Math.max(0, crew.infamy - crew.disrepute);
  const gained = Math.min(requested, room);
  crew.disrepute += gained;
  return { requested, gained, capped: gained < requested };
}

function refundPending(crew, secrets, token, { restoreCard = false, deleteCard = false } = {}) {
  const pending = secrets.pendingSpends?.[token];
  if (!pending) return null;
  for (const [key, count] of Object.entries(pending.amounts ?? {})) {
    if (!CARGO_KEYS.includes(key)) continue;
    crew.plunder[key] = (Number(crew.plunder?.[key]) || 0) + (Number(count) || 0);
  }
  if (pending.cardId) {
    if (restoreCard) {
      const card = secrets.infamyCards?.[pending.cardId];
      if (card) card.used = false;
    } else if (deleteCard && secrets.infamyCards) {
      delete secrets.infamyCards[pending.cardId];
    }
  }
  delete secrets.pendingSpends[token];
  return pending;
}

function spentTotalOf(pending) {
  return Object.values(pending?.amounts ?? {}).reduce(
    (sum, count) => sum + (Number(count) || 0),
    0
  );
}

/* ------------------------------- Регистрация ------------------------------- */

function registerHandlers() {
  /* ------------------------------ Корабль -------------------------------- */

  transaction("setShip", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const ship = { ...crew.ship };
    if (Object.hasOwn(payload, "name")) {
      ship.name = String(payload.name ?? "").trim().slice(0, 120);
    }
    if (Object.hasOwn(payload, "notes")) {
      ship.notes = String(payload.notes ?? "").slice(0, 4000);
    }
    if (Object.hasOwn(payload, "hold")) {
      const holdRaw = Number(payload.hold);
      if (!Number.isFinite(holdRaw)) return txError("Warning.InvalidValue", { field: "hold" });
      const hold = Math.trunc(holdRaw);
      if (hold < 0) return txError("Warning.InvalidValue", { field: "hold" });
      const used = usedHold(crew);
      if (hold > 0 && hold < used) {
        return txError("Plunder.HoldFull", { used, hold });
      }
      ship.hold = hold;
    }
    crew.ship = ship;
    await persistPublicCrew(party, crew);
    return { ok: true, ship: crew.ship };
  });

  /* ------------------------- Показатели и добыча ------------------------- */

  transaction("adjustScore", async (payload, { sender, party }) => {
    const score = String(payload.score ?? "");
    if (!SCORES.includes(score)) return txError("Warning.InvalidValue", { field: "score" });
    if (GM_SCORES.has(score)) {
      if (!sender.isGM) return txError("Warning.GMOnly");
    } else if (!canUserEditCrew(party, sender)) {
      return txError("Warning.NoPermission");
    }
    const delta = Math.trunc(Number(payload.delta) || 0);
    const crew = readCrew(party);
    let result;

    if (score === "infamy") {
      const cap = infamyCap(party);
      const finiteCap = Number.isFinite(cap);
      const max = finiteCap ? cap : 9999;
      const next = Math.clamp(crew.infamy + delta, 0, max);
      if (next === crew.infamy && delta > 0 && finiteCap) {
        return {
          ok: true,
          score,
          value: next,
          atCap: true,
          cap,
          level: averagePartyLevel(party),
          track: infamyTrack()
        };
      }
      crew.infamy = next;
      crew.disrepute = Math.min(crew.disrepute, next);
      result = next;
    } else if (score === "disrepute") {
      crew.disrepute = Math.clamp(crew.disrepute + delta, 0, crew.infamy);
      result = crew.disrepute;
    } else if (score === "crewDebt") {
      crew.crewDebt = Math.max(0, Math.trunc(crew.crewDebt + delta));
      result = crew.crewDebt;
    } else if (score === "morale") {
      crew.morale = Math.clamp(crew.morale + delta, -5, 5);
      result = crew.morale;
    } else if (score === "saleDCMod") {
      crew.saleDCMod = Math.clamp((Number(crew.saleDCMod) || 0) + delta, -10, 10);
      result = crew.saleDCMod;
    } else {
      crew.hands = Math.max(0, Math.trunc(crew.hands + delta));
      result = crew.hands;
    }

    if (delta !== 0) await persistPublicCrew(party, crew);
    return { ok: true, score, value: result };
  });

  transaction("setScore", async (payload, { sender, party }) => {
    const score = String(payload.score ?? "");
    if (!SCORES.includes(score)) return txError("Warning.InvalidValue", { field: "score" });
    if (GM_SCORES.has(score)) {
      if (!sender.isGM) return txError("Warning.GMOnly");
    } else if (!canUserEditCrew(party, sender)) {
      return txError("Warning.NoPermission");
    }
    const crew = readCrew(party);
    const raw = Number(payload.value);
    const n = Number.isFinite(raw) ? Math.trunc(raw) : 0;
    let result;

    if (score === "infamy") {
      const cap = infamyCap(party);
      const max = Number.isFinite(cap) ? cap : 9999;
      crew.infamy = Math.clamp(n, 0, max);
      crew.disrepute = Math.min(crew.disrepute, crew.infamy);
      result = crew.infamy;
    } else if (score === "disrepute") {
      crew.disrepute = Math.clamp(n, 0, crew.infamy);
      result = crew.disrepute;
    } else if (score === "crewDebt") {
      crew.crewDebt = Math.max(0, n);
      result = crew.crewDebt;
    } else if (score === "morale") {
      crew.morale = Math.clamp(n, -5, 5);
      result = crew.morale;
    } else if (score === "saleDCMod") {
      crew.saleDCMod = Math.clamp(n, -10, 10);
      result = crew.saleDCMod;
    } else {
      crew.hands = Math.max(0, n);
      result = crew.hands;
    }

    await persistPublicCrew(party, crew);
    return { ok: true, score, value: result };
  });

  transaction("adjustPlunder", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const category = String(payload.category ?? "");
    if (!CARGO_KEYS.includes(category)) {
      return txError("Warning.InvalidValue", { field: "category" });
    }
    const delta = Math.trunc(Number(payload.delta) || 0);
    const crew = readCrew(party);
    const current = Number(crew.plunder?.[category]) || 0;
    const next = Math.max(0, current + delta);
    const actual = next - current;
    if (!actual) return { ok: true, category, count: current, unchanged: true };

    const plunder = { ...crew.plunder, [category]: next };
    if (actual > 0 && !plunderFitsHold(crew, plunder)) {
      return txError("Plunder.HoldFull", {
        used: plunderBulk(plunder),
        hold: holdLimit(crew)
      });
    }

    crew.plunder = plunder;
    crew.log = appendLog(
      crew,
      {
        type: "plunder",
        text: loc(actual > 0 ? "Log.PlunderGained" : "Log.PlunderLost", {
          amount: Math.abs(actual),
          category: locz(`Cargo.${category}.Name`),
          reason: String(payload.reason ?? "") || "—"
        })
      },
      sender.name
    );
    await persistPublicCrew(party, crew);
    return { ok: true, category, count: next, delta: actual };
  });

  transaction("spendPlunder", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const plunder = { ...crew.plunder };
    const input = payload.amounts && typeof payload.amounts === "object" ? payload.amounts : {};
    const spent = {};
    let total = 0;

    for (const [category, raw] of Object.entries(input)) {
      if (!CARGO_KEYS.includes(category)) {
        return txError("Warning.InvalidValue", { field: "category" });
      }
      const count = Math.trunc(Number(raw) || 0);
      if (count <= 0) continue;
      if ((Number(plunder[category]) || 0) < count) {
        return txError("Plunder.NotEnough", {
          category: locz(`Cargo.${category}.Name`)
        });
      }
      plunder[category] -= count;
      spent[category] = count;
      total += count;
    }
    if (total <= 0) return txError("Warning.InvalidValue", { field: "amounts" });

    crew.plunder = plunder;
    crew.log = appendLog(
      crew,
      {
        type: "plunder",
        text: loc("Log.PlunderSpent", {
          amount: total,
          reason: String(payload.reason ?? "") || "—"
        })
      },
      sender.name
    );
    await persistPublicCrew(party, crew);
    return { ok: true, spent, total };
  });

  transaction("setCargoCount", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const category = String(payload.category ?? "");
    if (!CARGO_KEYS.includes(category)) {
      return txError("Warning.InvalidValue", { field: "category" });
    }
    const raw = Number(payload.count);
    if (!Number.isFinite(raw) || raw < 0) {
      return txError("Warning.InvalidValue", { field: "count" });
    }
    const count = Math.trunc(raw);
    const crew = readCrew(party);
    const current = Number(crew.plunder?.[category]) || 0;
    if (count === current) return { ok: true, category, count, unchanged: true };

    const plunder = { ...crew.plunder, [category]: count };
    if (count > current && !plunderFitsHold(crew, plunder)) {
      return txError("Plunder.HoldFull", {
        used: plunderBulk(plunder),
        hold: holdLimit(crew)
      });
    }

    crew.plunder = plunder;
    crew.log = appendLog(
      crew,
      {
        type: "plunder",
        text: loc(count > current ? "Log.PlunderGained" : "Log.PlunderLost", {
          amount: Math.abs(count - current),
          category: locz(`Cargo.${category}.Name`),
          reason: "—"
        })
      },
      sender.name
    );
    await persistPublicCrew(party, crew);
    return { ok: true, category, count, delta: count - current };
  });

  transaction("setPlayerNotes", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const portId = String(payload.portId ?? "");
    const crew = readCrew(party);
    const port = portId ? crew.settlements?.[portId] : null;
    if (!port) return txError("Plunder.NoPort");
    const notes = String(payload.notes ?? "").slice(0, 2000);
    port.playerNotes = notes;
    await persistPublicCrew(party, crew);
    return { ok: true, portId, notes };
  });

  /* -------------------------- Порт, избранное, экипаж --------------------- */

  transaction("resetPortLimit", async (payload, { sender, party }) => {
    if (!sender.isGM) return txError("Warning.GMOnly");
    const id = String(payload.settlementId ?? "");
    const crew = readCrew(party);
    const settlement = crew.settlements?.[id];
    if (!settlement) return txError("Infamy.NeedPort");
    if (!(Number(settlement.gained) || 0)) return { ok: true, gained: 0 };
    settlement.gained = 0;
    crew.log = appendLog(
      crew,
      { type: "adjust", text: loc("Log.PortLimitReset", { name: settlement.name }) },
      sender.name
    );
    await persistPublicCrew(party, crew);
    return { ok: true, gained: 0 };
  });

  transaction("setCurrentPort", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const requested = payload.portId == null ? null : String(payload.portId);
    let nextPort = null;
    if (requested) {
      if (!crew.settlements?.[requested]) return txError("Plunder.NoPort");
      nextPort = crew.currentPort === requested ? null : requested;
    }
    if (nextPort === crew.currentPort) {
      return { ok: true, currentPort: crew.currentPort, offerCleared: false };
    }

    const secrets = readSecrets(party);
    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    const hadOffer = Boolean(crew.offer || secrets.offer || crew.buyOffer || secrets.buyOffer);
    const hadSecretOffer = Boolean(secrets.offer || secrets.buyOffer);
    crew.currentPort = nextPort;
    crew.offer = null;
    crew.buyOffer = null;
    if (secrets.offer) secrets.offer = null;
    if (secrets.buyOffer) secrets.buyOffer = null;
    if (hadOffer) {
      crew.log = appendLog(
        crew,
        { type: "sale", text: locz("Log.OfferCleared") },
        sender.name
      );
    }
    await persistTransaction(party, {
      crew,
      secrets: hadSecretOffer ? secrets : undefined,
      prev
    });
    return { ok: true, currentPort: nextPort, offerCleared: hadOffer };
  });

  transaction("toggleFavored", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const portId = String(payload.portId ?? "");
    const crew = readCrew(party);
    if (!portId || !crew.settlements?.[portId]) return txError("Plunder.NoPort");
    const slots = favoredPortSlots(crew.infamy);
    const favored = [...crew.favoredPorts];
    const index = favored.indexOf(portId);
    if (index >= 0) {
      favored.splice(index, 1);
    } else if (favored.length >= slots) {
      return txError("Ports.NoSlots", { slots });
    } else {
      favored.push(portId);
    }
    crew.favoredPorts = favored;
    await persistPublicCrew(party, crew);
    return { ok: true, portId, favored: favored.includes(portId), slots };
  });

  transaction("addRoster", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const actor = await actorFromUuid(payload.actorUuid);
    if (!actor) return txError("Roster.NotActor");
    if (actor.id === party.id) return txError("Roster.NotActor");
    const crew = readCrew(party);
    const roster = [...(crew.roster ?? [])];
    if (
      roster.some((row) => row.uuid === actor.uuid) ||
      officerActors(party).some((member) => member.uuid === actor.uuid)
    ) {
      return txError("Roster.Duplicate", {}, "info");
    }
    if (roster.length >= 24) return txError("Roster.Full");
    const entry = {
      id: foundry.utils.randomID(),
      uuid: actor.uuid,
      name: actor.name,
      img: actor.img
    };
    roster.push(entry);
    crew.roster = roster;
    await persistPublicCrew(party, crew);
    return { ok: true, entry };
  });

  transaction("removeRoster", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const id = String(payload.rosterId ?? "");
    if (!id) return txError("Warning.InvalidValue", { field: "rosterId" });
    const crew = readCrew(party);
    const roster = (crew.roster ?? []).filter((entry) => entry.id !== id);
    crew.roster = roster;
    await persistPublicCrew(party, crew);
    return { ok: true, removedId: id };
  });

  /* ------------------------------- Продажа -------------------------------- */

  transaction("prepareSale", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const settlementId = String(payload.settlementId ?? crew.currentPort ?? "");
    if (!settlementId || crew.currentPort !== settlementId) {
      return txError("Plunder.PickPort");
    }
    const settlement = crew.settlements?.[settlementId];
    if (!settlement) return txError("Plunder.PickPort");

    const category = String(payload.category ?? "");
    if (!CARGO_KEYS.includes(category)) {
      return txError("Warning.InvalidValue", { field: "category" });
    }
    if ((Number(crew.plunder?.[category]) || 0) < 1) {
      return txError("Plunder.NotEnough", { category: locz(`Cargo.${category}.Name`) });
    }

    const actor = await actorFromUuid(payload.actorUuid);
    if (!isOfficer(party, actor)) return txError("Warning.NoMembers");
    const skill = String(payload.skill ?? "diplomacy");
    if (!actorHasSkill(actor, skill)) {
      return txError("Warning.NoStatistic", { skill });
    }

    const terms = termsFor(party, crew, settlementId, category, {
      secrets,
      level: averagePartyLevel(party)
    });
    if (!terms) return txError("Plunder.NoPort");

    return {
      ok: true,
      dc: terms.dc,
      settlementId,
      settlementName: settlement.name,
      category,
      actorUuid: actor.uuid,
      skill
    };
  });

  transaction("finishSale", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const settlementId = String(payload.settlementId ?? crew.currentPort ?? "");
    if (!settlementId || crew.currentPort !== settlementId) {
      return txError("Plunder.PickPort");
    }
    const settlement = crew.settlements?.[settlementId];
    if (!settlement) return txError("Plunder.PickPort");

    const category = String(payload.category ?? "");
    if (!CARGO_KEYS.includes(category)) {
      return txError("Warning.InvalidValue", { field: "category" });
    }
    if ((Number(crew.plunder?.[category]) || 0) < 1) {
      return txError("Plunder.NotEnough", { category: locz(`Cargo.${category}.Name`) });
    }

    const actor = await actorFromUuid(payload.actorUuid);
    if (!isOfficer(party, actor)) return txError("Warning.NoMembers");
    const skill = String(payload.skill ?? "diplomacy");
    const statistic = getStatistic(actor, skill);
    if (!actorHasSkill(actor, skill) || !statistic) {
      return txError("Warning.NoStatistic", { skill });
    }

    const terms = termsFor(party, crew, settlementId, category, {
      secrets,
      level: averagePartyLevel(party)
    });
    if (!terms) return txError("Plunder.NoPort");

    const totalRaw = Number(payload.total);
    const total = Number.isFinite(totalRaw) ? totalRaw : null;
    const percent = saleTermsFor(terms, total);
    const unitValue = Number(setting(SETTINGS.plunderValue)) || 100;
    const gold = Math.round((unitValue * percent) / 100);

    const offerId = foundry.utils.randomID();
    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    const publicOffer = { id: offerId, settlementId, category, gold };
    secrets.offer = {
      id: offerId,
      settlementId,
      category,
      gold,
      percent,
      total,
      dc: terms.dc,
      time: Date.now()
    };
    crew.offer = publicOffer;
    await persistTransaction(party, { crew, secrets, prev });

    const actorName = actor.name;
    const skillLabel = statistic.label ?? skill;
    const settlementName = settlement.name;
    const categoryLabel = locz(`Cargo.${category}.Name`);

    let publicMessageId = null;
    try {
      const publicMessage = await createChatCard({
        template: "plunder",
        data: {
          actorName,
          skillLabel,
          settlement: settlementName,
          category: categoryLabel,
          gold,
          illegal: terms.illegal,
          canAccept: true
        },
        actor,
        flags: {
          [MODULE_ID]: {
            saleCard: { partyId: party.id, offerId, sold: false }
          }
        }
      });
      publicMessageId = publicMessage?.id ?? null;
    } catch (error) {
      console.error(`${MODULE_ID} | не удалось создать карточку продажи`, error);
    }

    return {
      ok: true,
      offer: publicOffer,
      settlementName,
      publicMessageId
    };
  });

  transaction("acceptSale", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const offer = secrets.offer;
    if (!offer) return txError("Plunder.OfferGone");
    if (payload.offerId != null && String(payload.offerId) !== offer.id) {
      return txError("Plunder.OfferGone");
    }
    if (!crew.currentPort || offer.settlementId !== crew.currentPort) {
      return txError("Plunder.OfferGone");
    }
    const settlement = crew.settlements?.[offer.settlementId];
    if (!settlement) return txError("Plunder.NoPort");

    const category = offer.category;
    if (payload.category != null && String(payload.category) !== category) {
      return txError("Plunder.OfferCategory", {
        category: locz(`Cargo.${category}.Name`)
      });
    }
    if ((Number(crew.plunder?.[category]) || 0) < 1) {
      return txError("Plunder.NotEnough", { category: locz(`Cargo.${category}.Name`) });
    }
    const gp = Math.max(0, Math.round(Number(offer.gold) || 0));

    let message = null;
    let saleCard = null;
    const messageId = payload.messageId ? String(payload.messageId) : null;
    if (messageId) {
      message = game.messages?.get?.(messageId) ?? null;
      saleCard = message?.getFlag?.(MODULE_ID, "saleCard") ?? null;
      if (
        !message ||
        !saleCard ||
        String(saleCard.partyId) !== party.id ||
        String(saleCard.offerId) !== offer.id
      ) {
        return txError("Plunder.OfferGone");
      }
      if (saleCard.sold === true) return txError("Plunder.AlreadySold", {}, "info");
    }

    const inventory = party.inventory;
    if (gp > 0 && typeof inventory?.addCurrency !== "function") {
      return txError("Plunder.NoTreasury");
    }

    let cardMarked = false;
    if (message && saleCard) {
      try {
        await message.update({
          [`flags.${MODULE_ID}.saleCard`]: { ...saleCard, sold: true }
        });
        cardMarked = true;
      } catch (error) {
        console.error(`${MODULE_ID} | не удалось отметить карточку проданной`, error);
        return txError("Warning.TransactionFailed", { action: "acceptSale" }, "error");
      }
    }

    let goldAdded = false;
    try {
      if (gp > 0) {
        await inventory.addCurrency({ gp });
        goldAdded = true;
      }
      const plunder = {
        ...crew.plunder,
        [category]: (Number(crew.plunder?.[category]) || 0) - 1
      };
      crew.plunder = plunder;
      crew.log = appendLog(
        crew,
        {
          type: "sale",
          text: loc("Log.Sold", {
            category: locz(`Cargo.${category}.Name`),
            gold: gp,
            settlement: settlement.name || "—"
          })
        },
        sender.name
      );
      await persistPublicCrew(party, crew);
      return {
        ok: true,
        offerId: offer.id,
        category,
        gold: gp,
        settlementName: settlement.name,
        sold: true
      };
    } catch (error) {
      console.error(`${MODULE_ID} | acceptSale не удался`, error);
      try {
        if (goldAdded) await inventory.removeCurrency({ gp }, { byValue: true });
        if (message && cardMarked) {
          await message.update({
            [`flags.${MODULE_ID}.saleCard`]: { ...saleCard, sold: false }
          });
        }
      } catch (rollbackError) {
        console.error(`${MODULE_ID} | откат acceptSale не удался`, rollbackError);
      }
      return txError("Warning.TransactionFailed", { action: "acceptSale" }, "error");
    }
  });

  transaction("clearSaleOffer", async (_payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const hadOffer = Boolean(crew.offer || secrets.offer);
    if (!hadOffer) return { ok: true, cleared: false };
    const hadSecretOffer = Boolean(secrets.offer);
    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    crew.offer = null;
    if (secrets.offer) secrets.offer = null;
    crew.log = appendLog(
      crew,
      { type: "sale", text: locz("Log.OfferCleared") },
      sender.name
    );
    await persistTransaction(party, {
      crew,
      secrets: hadSecretOffer ? secrets : undefined,
      prev
    });
    return { ok: true, cleared: true };
  });

  /* -------------------------------- Закупка ------------------------------- */

  transaction("finishBuy", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const settlementId = crew.currentPort;
    const settlement = settlementId ? crew.settlements?.[settlementId] : null;
    if (!settlement) return txError("Plunder.PickPort");

    const category = String(payload.category ?? "");
    if (!CARGO_KEYS.includes(category)) {
      return txError("Warning.InvalidValue", { field: "category" });
    }
    const actor = await actorFromUuid(payload.actorUuid);
    if (!isOfficer(party, actor)) return txError("Warning.NoMembers");
    const skill = String(payload.skill ?? "");
    const statistic = getStatistic(actor, skill);
    if (!actorHasSkill(actor, skill) || !statistic) {
      return txError("Warning.NoStatistic", { skill });
    }

    const total =
      payload.total == null || payload.total === ""
        ? null
        : Number.isFinite(Number(payload.total))
          ? Number(payload.total)
          : null;
    const buy = buyUnitGold(party, crew, settlementId, category, {
      secrets,
      level: averagePartyLevel(party),
      total
    });
    if (!buy?.terms?.buyable) return txError("Plunder.NoBuy");

    const offerId = foundry.utils.randomID();
    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    const publicOffer = { id: offerId, settlementId, category, gold: buy.gold };
    secrets.buyOffer = {
      id: offerId,
      settlementId,
      category,
      gold: buy.gold,
      percent: buy.percent,
      total,
      dc: buy.terms.dc,
      time: Date.now()
    };
    crew.buyOffer = publicOffer;
    await persistTransaction(party, { crew, secrets, prev });

    try {
      await createChatCard({
        template: "buy",
        data: {
          actorName: actor.name,
          skillLabel: statistic.label ?? skill,
          settlement: settlement.name,
          category: locz(`Cargo.${category}.Name`),
          gold: buy.gold,
          canAccept: true
        },
        actor,
        flags: {
          [MODULE_ID]: {
            buyCard: { partyId: party.id, offerId, bought: false }
          }
        }
      });
    } catch (error) {
      console.error(`${MODULE_ID} | не удалось создать карточку покупки`, error);
    }

    return { ok: true, offer: publicOffer };
  });

  transaction("acceptBuy", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const offer = secrets.buyOffer;
    if (!offer) return txError("Plunder.BuyOfferGone");
    if (payload.offerId != null && String(payload.offerId) !== offer.id) {
      return txError("Plunder.BuyOfferGone");
    }
    if (!crew.currentPort || offer.settlementId !== crew.currentPort) {
      return txError("Plunder.BuyOfferGone");
    }
    const settlement = crew.settlements?.[offer.settlementId];
    if (!settlement) return txError("Plunder.NoPort");
    const category = offer.category;
    const gold = Math.max(0, Math.round(Number(offer.gold) || 0));

    let message = null;
    let buyCard = null;
    const messageId = payload.messageId ? String(payload.messageId) : null;
    if (messageId) {
      message = game.messages?.get?.(messageId) ?? null;
      buyCard = message?.getFlag?.(MODULE_ID, "buyCard") ?? null;
      if (
        !message ||
        !buyCard ||
        String(buyCard.partyId) !== party.id ||
        String(buyCard.offerId) !== offer.id
      ) {
        return txError("Plunder.BuyOfferGone");
      }
      if (buyCard.bought === true) return txError("Plunder.AlreadyBought", {}, "info");
    }

    const plunder = {
      ...crew.plunder,
      [category]: (Number(crew.plunder?.[category]) || 0) + 1
    };
    if (!plunderFitsHold(crew, plunder)) {
      return txError("Plunder.HoldFull", {
        used: plunderBulk(plunder),
        hold: holdLimit(crew)
      });
    }
    const inventory = party.inventory;
    if (typeof inventory?.removeCurrency !== "function") {
      return txError("Plunder.NoTreasury");
    }
    const copperHave = Number(inventory.currency?.copperValue);
    if (Number.isFinite(copperHave) && copperHave < gold * 100) {
      return txError("Plunder.NotEnoughGold", { gold });
    }

    let cardMarked = false;
    if (message && buyCard) {
      try {
        await message.update({
          [`flags.${MODULE_ID}.buyCard`]: { ...buyCard, bought: true }
        });
        cardMarked = true;
      } catch (error) {
        console.error(`${MODULE_ID} | не удалось отметить карточку купленной`, error);
        return txError("Warning.TransactionFailed", { action: "acceptBuy" }, "error");
      }
    }

    let removed = false;
    try {
      if (gold > 0) {
        const paid = await inventory.removeCurrency({ gp: gold }, { byValue: true });
        if (!paid) {
          if (message && cardMarked) {
            await message.update({
              [`flags.${MODULE_ID}.buyCard`]: { ...buyCard, bought: false }
            });
          }
          return txError("Plunder.NotEnoughGold", { gold });
        }
        removed = true;
      }
      crew.plunder = plunder;
      crew.log = appendLog(
        crew,
        {
          type: "plunder",
          text: loc("Log.Bought", {
            amount: 1,
            category: locz(`Cargo.${category}.Name`),
            gold,
            settlement: settlement.name
          })
        },
        sender.name
      );
      await persistPublicCrew(party, crew);
      return { ok: true, category, gold, bought: true };
    } catch (error) {
      console.error(`${MODULE_ID} | acceptBuy не удался`, error);
      try {
        if (removed) await inventory.addCurrency({ gp: gold });
        if (message && cardMarked) {
          await message.update({
            [`flags.${MODULE_ID}.buyCard`]: { ...buyCard, bought: false }
          });
        }
      } catch (rollbackError) {
        console.error(`${MODULE_ID} | откат acceptBuy не удался`, rollbackError);
      }
      return txError("Warning.TransactionFailed", { action: "acceptBuy" }, "error");
    }
  });

  transaction("clearBuyOffer", async (_payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const hadOffer = Boolean(crew.buyOffer || secrets.buyOffer);
    if (!hadOffer) return { ok: true, cleared: false };
    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    crew.buyOffer = null;
    secrets.buyOffer = null;
    await persistTransaction(party, { crew, secrets, prev });
    return { ok: true, cleared: true };
  });

  transaction("prepareBuy", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const settlementId = String(payload.settlementId ?? crew.currentPort ?? "");
    if (!settlementId || crew.currentPort !== settlementId) return txError("Plunder.PickPort");
    const settlement = crew.settlements?.[settlementId];
    if (!settlement) return txError("Plunder.PickPort");

    const category = String(payload.category ?? "");
    if (!CARGO_KEYS.includes(category)) {
      return txError("Warning.InvalidValue", { field: "category" });
    }
    const actor = await actorFromUuid(payload.actorUuid);
    if (!isOfficer(party, actor)) return txError("Warning.NoMembers");
    const skill = String(payload.skill ?? "diplomacy");
    if (!actorHasSkill(actor, skill)) return txError("Warning.NoStatistic", { skill });

    const buy = buyUnitGold(party, crew, settlementId, category, {
      secrets,
      level: averagePartyLevel(party)
    });
    if (!buy?.terms?.buyable) return txError("Plunder.NoBuy");
    return {
      ok: true,
      dc: buy.terms.dc,
      settlementId,
      category,
      actorUuid: actor.uuid,
      skill
    };
  });

  transaction("quoteBuy", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const settlementId = crew.currentPort;
    const category = String(payload.category ?? "");
    if (!CARGO_KEYS.includes(category)) {
      return txError("Warning.InvalidValue", { field: "category" });
    }
    const amount = Math.max(1, Math.trunc(Number(payload.count) || 0));
    const total =
      payload.total == null || payload.total === ""
        ? null
        : Number.isFinite(Number(payload.total))
          ? Number(payload.total)
          : null;
    const buy = buyUnitGold(party, crew, settlementId, category, {
      secrets,
      level: averagePartyLevel(party),
      total
    });
    if (!buy?.terms?.buyable) return txError("Plunder.NoBuy");
    return {
      ok: true,
      gold: Math.max(0, Math.round(buy.gold * amount)),
      unit: buy.gold,
      percent: buy.percent,
      amount
    };
  });

  transaction("buyPlunder", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const settlementId = crew.currentPort;
    const settlement = settlementId ? crew.settlements?.[settlementId] : null;
    if (!settlement) return txError("Plunder.PickPort");

    const category = String(payload.category ?? "");
    if (!CARGO_KEYS.includes(category)) {
      return txError("Warning.InvalidValue", { field: "category" });
    }
    const rawCount = Number(payload.count);
    const amount = Math.trunc(rawCount);
    if (!Number.isFinite(rawCount) || amount < 1) {
      return txError("Warning.InvalidValue", { field: "count" });
    }

    const total =
      payload.total == null || payload.total === ""
        ? null
        : Number.isFinite(Number(payload.total))
          ? Number(payload.total)
          : null;
    if (payload.actorUuid) {
      const actor = await actorFromUuid(payload.actorUuid);
      if (!isOfficer(party, actor)) return txError("Warning.NoMembers");
      const skill = String(payload.skill ?? "");
      if (!actorHasSkill(actor, skill)) return txError("Warning.NoStatistic", { skill });
    }

    const direct = sender.isGM && payload.direct === true;
    const buy = buyUnitGold(party, crew, settlementId, category, {
      secrets,
      level: averagePartyLevel(party),
      total
    });
    if (!direct && !buy?.terms?.buyable) return txError("Plunder.NoBuy");
    let gold;
    if (direct) {
      const unit = Number(payload.gold);
      if (!Number.isFinite(unit) || unit < 0) {
        return txError("Warning.InvalidValue", { field: "gold" });
      }
      gold = Math.round(unit) * amount;
    } else {
      gold = Math.max(0, Math.round(buy.gold * amount));
    }

    const plunder = {
      ...crew.plunder,
      [category]: (Number(crew.plunder?.[category]) || 0) + amount
    };
    if (!plunderFitsHold(crew, plunder)) {
      return txError("Plunder.HoldFull", {
        used: plunderBulk(plunder),
        hold: holdLimit(crew)
      });
    }

    const inventory = party.inventory;
    if (typeof inventory?.removeCurrency !== "function") {
      return txError("Plunder.NoTreasury");
    }
    const copperHave = Number(inventory.currency?.copperValue);
    if (Number.isFinite(copperHave) && copperHave < gold * 100) {
      return txError("Plunder.NotEnoughGold", { gold });
    }

    let removed = false;
    try {
      const paid = await inventory.removeCurrency({ gp: gold }, { byValue: true });
      if (!paid) return txError("Plunder.NotEnoughGold", { gold });
      removed = true;
      crew.plunder = plunder;
      crew.log = appendLog(
        crew,
        {
          type: "plunder",
          text: loc("Log.Bought", {
            amount,
            category: locz(`Cargo.${category}.Name`),
            gold,
            settlement: settlement.name
          })
        },
        sender.name
      );
      await persistPublicCrew(party, crew);
      return {
        ok: true,
        category,
        amount,
        gold
      };
    } catch (error) {
      console.error(`${MODULE_ID} | buyPlunder не удался`, error);
      if (removed) {
        try {
          await inventory.addCurrency({ gp: gold });
        } catch (rollbackError) {
          console.error(`${MODULE_ID} | откат buyPlunder не удался`, rollbackError);
        }
      }
      return txError("Warning.TransactionFailed", { action: "buyPlunder" }, "error");
    }
  });

  /* ------------------------- Продажа ведущим без броска -------------------- */

  transaction("sellDirect", async (payload, { sender, party }) => {
    if (!sender.isGM) return txError("Warning.GMOnly");
    const crew = readCrew(party);
    const settlementId = crew.currentPort;
    const settlement = settlementId ? crew.settlements?.[settlementId] : null;
    if (!settlement) return txError("Plunder.PickPort");

    const category = String(payload.category ?? "");
    if (!CARGO_KEYS.includes(category)) {
      return txError("Warning.InvalidValue", { field: "category" });
    }
    const rawCount = Number(payload.count);
    const amount = Math.trunc(rawCount);
    if (!Number.isFinite(rawCount) || amount < 1) {
      return txError("Warning.InvalidValue", { field: "count" });
    }
    if ((Number(crew.plunder?.[category]) || 0) < amount) {
      return txError("Plunder.NotEnough", { category: locz(`Cargo.${category}.Name`) });
    }

    const rawGold = Number(payload.gold);
    if (!Number.isFinite(rawGold) || rawGold < 0) {
      return txError("Warning.InvalidValue", { field: "gold" });
    }
    const unitGold = Math.round(rawGold);
    const gold = Math.max(0, unitGold * amount);

    const inventory = party.inventory;
    if (gold > 0 && typeof inventory?.addCurrency !== "function") {
      return txError("Plunder.NoTreasury");
    }

    let goldAdded = false;
    try {
      if (gold > 0) {
        await inventory.addCurrency({ gp: gold });
        goldAdded = true;
      }
      crew.plunder = {
        ...crew.plunder,
        [category]: (Number(crew.plunder?.[category]) || 0) - amount
      };
      crew.log = appendLog(
        crew,
        {
          type: "sale",
          text: loc("Log.SoldDirect", {
            amount,
            category: locz(`Cargo.${category}.Name`),
            gold,
            settlement: settlement.name || "—"
          })
        },
        sender.name
      );
      await persistPublicCrew(party, crew);
      return {
        ok: true,
        category,
        amount,
        gold,
        settlementName: settlement.name
      };
    } catch (error) {
      console.error(`${MODULE_ID} | sellDirect не удался`, error);
      if (goldAdded) {
        try {
          await inventory.removeCurrency({ gp: gold }, { byValue: true });
        } catch (rollbackError) {
          console.error(`${MODULE_ID} | откат sellDirect не удался`, rollbackError);
        }
      }
      return txError("Warning.TransactionFailed", { action: "sellDirect" }, "error");
    }
  });

  /* ----------------------------- Доля команды ----------------------------- */

  transaction("payCrew", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const debt = Number(crew.crewDebt) || 0;
    if (debt <= 0) return txError("Crew.NoDebt", {}, "info");
    const input = payload.amounts && typeof payload.amounts === "object" ? payload.amounts : {};
    const capped = {};
    let remaining = debt;

    for (const category of CARGO_KEYS) {
      if (remaining <= 0) break;
      const raw = Math.trunc(Number(input[category]) || 0);
      if (raw <= 0) continue;
      const have = Number(crew.plunder?.[category]) || 0;
      if (have < raw) {
        return txError("Plunder.NotEnough", {
          category: locz(`Cargo.${category}.Name`)
        });
      }
      const take = Math.min(remaining, raw);
      if (take > 0) {
        capped[category] = take;
        remaining -= take;
      }
    }

    const total = debt - remaining;
    if (total <= 0) return txError("Crew.NothingSelected", {}, "info");

    const plunder = { ...crew.plunder };
    for (const [category, count] of Object.entries(capped)) {
      plunder[category] = Math.max(0, (Number(plunder[category]) || 0) - count);
    }
    const nextDebt = Math.max(0, debt - total);
    crew.plunder = plunder;
    crew.crewDebt = nextDebt;
    crew.crewPaid = (Number(crew.crewPaid) || 0) + total;
    if (debt > 0 && nextDebt === 0) {
      crew.morale = Math.clamp((Number(crew.morale) || 0) + 1, -5, 5);
    }
    crew.log = appendLog(
      crew,
      {
        type: "plunder",
        text: loc("Log.PlunderSpent", {
          amount: total,
          reason: locz("Crew.Payment")
        })
      },
      sender.name
    );
    await persistPublicCrew(party, crew);
    return { ok: true, paid: total, debt: nextDebt, morale: crew.morale };
  });

  /* ------------------------------- Притязания ----------------------------- */

  transaction("buyImposition", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const key = String(payload.key ?? "");
    const crew = readCrew(party);
    const imposition = findImposition(key);
    if (!imposition || !impositionUnlocked(imposition, crew.infamy)) {
      return txError("Imposition.Locked");
    }
    const cost = impositionCost(imposition, crew.infamy);
    if (crew.disrepute < cost) return txError("Imposition.NotEnough", { cost });

    const name = impositionName(imposition);
    crew.disrepute = crew.disrepute - cost;
    crew.impositions = [
      { key, cost, time: Date.now(), user: sender.name },
      ...(crew.impositions ?? [])
    ].slice(0, 50);
    crew.log = appendLog(
      crew,
      {
        type: "imposition",
        text: loc("Log.Imposition", { name, cost })
      },
      sender.name
    );
    await persistPublicCrew(party, crew);
    return { ok: true, key, cost, remaining: crew.disrepute };
  });

  transaction("adjustScores", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const cap = infamyCap(party);
    const max = Number.isFinite(cap) ? cap : 9999;
    const deltaInfamy = Math.trunc(Number(payload.infamy) || 0);
    const deltaDisrepute = Math.trunc(Number(payload.disrepute) || 0);
    const nextInfamy = Math.clamp(crew.infamy + deltaInfamy, 0, max);
    const nextDisrepute = Math.clamp(crew.disrepute + deltaDisrepute, 0, nextInfamy);
    crew.infamy = nextInfamy;
    crew.disrepute = nextDisrepute;
    crew.log = appendLog(
      crew,
      {
        type: "adjust",
        text: loc("Log.Adjusted", {
          infamy: signed(deltaInfamy),
          disrepute: signed(deltaDisrepute),
          reason: String(payload.reason ?? "") || "—"
        })
      },
      sender.name
    );
    await persistPublicCrew(party, crew);
    return { ok: true, infamy: nextInfamy, disrepute: nextDisrepute };
  });

  transaction("sacrifice", async (_payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    if (!impositionSacrificeUnlocked(crew.infamy)) {
      return txError("Crew.SacrificeLocked");
    }
    const roll = await new Roll("1d3").evaluate();
    const rolled = Number(roll.total) || 0;
    const gained = Math.min(rolled, Math.max(0, crew.infamy - crew.disrepute));
    crew.disrepute += gained;
    crew.log = appendLog(
      crew,
      { type: "sacrifice", text: loc("Log.Sacrifice", { amount: gained }) },
      sender.name
    );
    await persistPublicCrew(party, crew);
    try {
      await roll.toMessage({
        flavor: `<strong>${locz("Crew.Sacrifice")}</strong> — ${loc("Log.Sacrifice", { amount: gained })}`,
        speaker: ChatMessage.getSpeaker({ actor: party })
      });
    } catch (error) {
      console.error(`${MODULE_ID} | не удалось показать бросок жертвы`, error);
    }
    return { ok: true, rolled, gained, disrepute: crew.disrepute };
  });

  /* ----------------------------- Дурная слава ----------------------------- */

  transaction("grantInfamy", async (payload, { sender, party }) => {
    if (!sender.isGM) return txError("Warning.GMOnly");
    const crew = readCrew(party);
    const amount = Math.max(0, Math.trunc(Number(payload.amount) || 0));
    const reason = String(payload.reason ?? "");
    const settlementId = payload.settlementId ? String(payload.settlementId) : null;
    const grant = applyInfamyGrant(party, crew, amount, {
      settlementId: settlementId && crew.settlements?.[settlementId] ? settlementId : null
    });
    crew.log = appendLog(
      crew,
      {
        type: "infamy",
        text: loc("Log.InfamyGained", { amount: grant.allowed, reason: reason || "—" })
      },
      sender.name
    );
    await persistPublicCrew(party, crew);
    return {
      ok: true,
      granted: grant.allowed,
      capped: grant.capped,
      crossed: grant.crossed,
      infamy: grant.infamy,
      threshold: grant.crossed
        ? { title: currentTitle(grant.infamy), infamy: grant.infamy }
        : null
    };
  });

  transaction("grantDisrepute", async (payload, { sender, party }) => {
    if (!sender.isGM) return txError("Warning.GMOnly");
    const crew = readCrew(party);
    const amount = Math.max(0, Math.trunc(Number(payload.amount) || 0));
    const reason = String(payload.reason ?? "");
    const grant = applyDisreputeGrant(crew, amount);
    if (!grant.gained) return { ok: true, granted: 0 };
    crew.log = appendLog(
      crew,
      {
        type: "infamy",
        text: loc("Log.Daring", {
          amount: grant.gained,
          reason: reason || locz("Daring.Activity")
        })
      },
      sender.name
    );
    await persistPublicCrew(party, crew);
    return { ok: true, granted: grant.gained };
  });

  transaction("beginInfamy", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const settlementId = crew.currentPort;
    const settlement = settlementId ? crew.settlements?.[settlementId] : null;
    if (!settlement) return txError("Infamy.NeedPort");
    if (payload.settlementId && String(payload.settlementId) !== settlementId) {
      return txError("Infamy.NeedPort");
    }
    if (settlement.locked) {
      return txError("Infamy.PortLocked", { name: settlement.name });
    }
    if ((Number(settlement.gained) || 0) >= SETTLEMENT_CAP) {
      return txError("Infamy.PortCapped", {
        name: settlement.name,
        cap: SETTLEMENT_CAP
      });
    }

    const actor = await actorFromUuid(payload.actorUuid);
    if (!isOfficer(party, actor)) return txError("Warning.NoMembers");
    const skill = String(payload.skill ?? "");
    if (!actorHasSkill(actor, skill)) {
      return txError("Warning.NoStatistic", { skill });
    }

    const spendAmounts = {};
    const inputSpend =
      payload.spend && typeof payload.spend === "object" ? payload.spend : {};
    for (const category of CARGO_KEYS) {
      const count = Math.trunc(Number(inputSpend[category]) || 0);
      if (count <= 0) continue;
      if (count > (Number(crew.plunder?.[category]) || 0)) {
        return txError("Plunder.NotEnough", {
          category: locz(`Cargo.${category}.Name`)
        });
      }
      spendAmounts[category] = count;
    }

    const secretDC = Number(secretPortOf(secrets, settlementId)?.infamyDC);
    const requestedDC = Number(payload.dc);
    const targetDC =
      sender.isGM && Number.isFinite(requestedDC) && requestedDC > 0
        ? Math.trunc(requestedDC)
        : Number.isFinite(secretDC) && secretDC > 0
          ? Math.trunc(secretDC)
          : defaultInfamyDC(party);

    const cardId = foundry.utils.randomID();
    const token = foundry.utils.randomID();
    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    for (const [category, count] of Object.entries(spendAmounts)) {
      crew.plunder[category] = Math.max(0, (Number(crew.plunder[category]) || 0) - count);
    }
    // Пока бросок не завершён, карточка не даёт права на переброс.
    secrets.infamyCards[cardId] = {
      actorUuid: actor.uuid,
      skill,
      settlementId,
      dc: targetDC,
      used: true
    };
    secrets.pendingSpends[token] = {
      amounts: spendAmounts,
      reason: "infamy",
      cardId
    };
    await persistTransaction(party, { crew, secrets, prev });
    return {
      ok: true,
      token,
      cardId,
      dc: targetDC,
      settlementId,
      skill,
      actorUuid: actor.uuid,
      spentTotal: spentTotalOf({ amounts: spendAmounts })
    };
  });

  transaction("cancelInfamy", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const token = String(payload.token ?? "");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const pending = secrets.pendingSpends?.[token];
    if (!pending || pending.reason !== "infamy") return { ok: true, refunded: false };
    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    refundPending(crew, secrets, token, { deleteCard: true });
    await persistTransaction(party, { crew, secrets, prev });
    return { ok: true, refunded: true };
  });

  transaction("finishInfamy", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const token = String(payload.token ?? "");
    const cardId = String(payload.cardId ?? "");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const pending = secrets.pendingSpends?.[token];
    if (!pending || pending.reason !== "infamy" || pending.cardId !== cardId) {
      return txError("Infamy.SpendExpired");
    }
    const card = secrets.infamyCards?.[cardId];
    if (!card) return txError("Infamy.SpendExpired");

    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    const settlementId = card.settlementId;
    const settlement = crew.settlements?.[settlementId];
    if (crew.currentPort !== settlementId || !settlement) {
      refundPending(crew, secrets, token, { deleteCard: true });
      await persistTransaction(party, { crew, secrets, prev });
      return txError("Infamy.NeedPort");
    }

    const actor = await actorFromUuid(card.actorUuid);
    const actorName = actor?.name ?? "—";
    const settlementName = settlement.name;
    const degree = Math.clamp(Math.trunc(Number(payload.degree) || 0), 0, 3);
    const amount = degree >= 3 ? 2 : degree >= 2 ? 1 : 0;
    const spentTotal = spentTotalOf(pending);
    const grant = applyInfamyGrant(party, crew, amount, { settlementId });
    const earned = degree <= 1;

    card.used = !earned;
    delete secrets.pendingSpends[token];

    if (spentTotal > 0) {
      crew.log = appendLog(
        crew,
        {
          type: "plunder",
          text: loc("Log.PlunderSpent", {
            amount: spentTotal,
            reason: locz("Infamy.Activity")
          })
        },
        sender.name
      );
    }
    crew.log = appendLog(
      crew,
      {
        type: "infamy",
        text: loc("Log.InfamyGained", {
          amount: grant.allowed,
          reason: `${locz("Infamy.Activity")}: ${actorName}`
        })
      },
      sender.name
    );

    await persistTransaction(party, { crew, secrets, prev });

    const canReroll = earned && totalPlunder(crew) >= 3;
    const skillLabel = actor ? getStatistic(actor, card.skill)?.label ?? card.skill : card.skill;
    const degreeData = degreeInfo(degree);
    let messageId = null;
    try {
      const message = await createChatCard({
        template: "infamy",
        data: {
          actorName,
          skillLabel,
          settlement: settlementName,
          degree,
          degreeKey: degreeData.key,
          degreeLabel: degreeData.label,
          amount,
          granted: grant.allowed,
          capped: grant.allowed < amount,
          spentTotal,
          canReroll
        },
        actor,
        flags: {
          [MODULE_ID]: {
            infamyCard: { cardId, partyId: party.id, rerolled: false }
          }
        }
      });
      messageId = message?.id ?? null;
    } catch (error) {
      console.error(`${MODULE_ID} | не удалось создать карточку славы`, error);
    }

    return {
      ok: true,
      degree,
      amount,
      granted: grant.allowed,
      capped: grant.allowed < amount,
      crossed: grant.crossed,
      infamy: grant.infamy,
      settlementName,
      canReroll,
      cardId,
      settlementId,
      spentTotal,
      messageId,
      threshold: grant.crossed
        ? { title: currentTitle(grant.infamy), infamy: grant.infamy }
        : null
    };
  });

  transaction("beginInfamyReroll", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const cardId = String(payload.cardId ?? "");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const card = secrets.infamyCards?.[cardId];
    if (!card || card.used !== false) return txError("Infamy.RerollUnavailable");
    if (!crew.currentPort || crew.currentPort !== card.settlementId) {
      return txError("Infamy.NeedPort");
    }
    if (!crew.settlements?.[card.settlementId]) return txError("Infamy.NeedPort");

    const actor = await actorFromUuid(card.actorUuid);
    if (!isOfficer(party, actor)) return txError("Warning.NoPermission");

    const amounts = takeAnyPlunder(crew, 3);
    if (!amounts) return txError("Infamy.RerollNeed");

    const token = foundry.utils.randomID();
    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    for (const [category, count] of Object.entries(amounts)) {
      crew.plunder[category] = Math.max(0, (Number(crew.plunder[category]) || 0) - count);
    }
    card.used = true;
    secrets.pendingSpends[token] = { amounts, reason: "reroll", cardId };
    await persistTransaction(party, { crew, secrets, prev });

    return {
      ok: true,
      token,
      cardId,
      dc: Number.isFinite(Number(card.dc)) ? Number(card.dc) : defaultInfamyDC(party),
      settlementId: card.settlementId,
      skill: card.skill,
      actorUuid: card.actorUuid,
      spentTotal: 3
    };
  });

  transaction("cancelInfamyReroll", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const token = String(payload.token ?? "");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const pending = secrets.pendingSpends?.[token];
    if (!pending || pending.reason !== "reroll") return { ok: true, refunded: false };
    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    refundPending(crew, secrets, token, { restoreCard: true });
    await persistTransaction(party, { crew, secrets, prev });
    return { ok: true, refunded: true };
  });

  transaction("finishInfamyReroll", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const token = String(payload.token ?? "");
    const cardId = String(payload.cardId ?? "");
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const pending = secrets.pendingSpends?.[token];
    if (!pending || pending.reason !== "reroll" || pending.cardId !== cardId) {
      return txError("Infamy.SpendExpired");
    }
    const card = secrets.infamyCards?.[cardId];
    if (!card || card.used !== true) return txError("Infamy.SpendExpired");

    const prev = {
      crew: foundry.utils.deepClone(crew),
      secrets: foundry.utils.deepClone(secrets)
    };
    const settlementId = card.settlementId;
    const settlement = crew.settlements?.[settlementId];
    if (crew.currentPort !== settlementId || !settlement) {
      refundPending(crew, secrets, token, { restoreCard: true });
      await persistTransaction(party, { crew, secrets, prev });
      return txError("Infamy.NeedPort");
    }

    const actor = await actorFromUuid(card.actorUuid);
    const actorName = actor?.name ?? "—";
    const settlementName = settlement.name;
    const degree = Math.clamp(Math.trunc(Number(payload.degree) || 0), 0, 3);
    const amount = degree >= 3 ? 2 : degree >= 2 ? 1 : 0;
    const spentTotal = spentTotalOf(pending);
    const grant = applyInfamyGrant(party, crew, amount, { settlementId });
    if (degree >= 2) {
      const current = crew.settlements?.[settlementId];
      if (current) current.locked = false;
    }
    delete secrets.pendingSpends[token];

    crew.log = appendLog(
      crew,
      {
        type: "plunder",
        text: loc("Log.PlunderSpent", {
          amount: spentTotal,
          reason: locz("Infamy.Reroll")
        })
      },
      sender.name
    );
    crew.log = appendLog(
      crew,
      {
        type: "infamy",
        text: loc("Log.InfamyGained", {
          amount: grant.allowed,
          reason: `${locz("Infamy.Activity")}: ${actorName}`
        })
      },
      sender.name
    );

    await persistTransaction(party, { crew, secrets, prev });

    const messageId = payload.messageId ? String(payload.messageId) : null;
    if (messageId) {
      const source = game.messages?.get?.(messageId) ?? null;
      const flag = source?.getFlag?.(MODULE_ID, "infamyCard");
      if (source && flag && String(flag.cardId) === cardId) {
        try {
          await source.update({
            [`flags.${MODULE_ID}.infamyCard`]: { ...flag, rerolled: true }
          });
        } catch (error) {
          console.error(`${MODULE_ID} | не удалось обновить карточку переброса`, error);
        }
      }
    }

    const skillLabel = actor ? getStatistic(actor, card.skill)?.label ?? card.skill : card.skill;
    const degreeData = degreeInfo(degree);
    let rerollMessageId = null;
    try {
      const message = await createChatCard({
        template: "infamy",
        data: {
          actorName,
          skillLabel,
          settlement: settlementName,
          degree,
          degreeKey: degreeData.key,
          degreeLabel: degreeData.label,
          amount,
          granted: grant.allowed,
          capped: grant.allowed < amount,
          spentTotal,
          canReroll: false
        },
        actor,
        flags: {
          [MODULE_ID]: {
            infamyCard: { cardId, partyId: party.id, rerolled: true }
          }
        }
      });
      rerollMessageId = message?.id ?? null;
    } catch (error) {
      console.error(`${MODULE_ID} | не удалось создать карточку переброса`, error);
    }

    return {
      ok: true,
      degree,
      amount,
      granted: grant.allowed,
      capped: grant.allowed < amount,
      crossed: grant.crossed,
      infamy: grant.infamy,
      settlementName,
      canReroll: false,
      rerolled: true,
      cardId,
      settlementId,
      spentTotal,
      messageId: rerollMessageId,
      threshold: grant.crossed
        ? { title: currentTitle(grant.infamy), infamy: grant.infamy }
        : null
    };
  });

  /* ------------------------- Исключительная дерзость ---------------------- */

  transaction("prepareDaring", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    if (crew.infamy <= crew.disrepute) return txError("Award.Daring.NoRoom");
    const actor = await actorFromUuid(payload.actorUuid);
    if (!isOfficer(party, actor)) return txError("Warning.NoMembers");
    const skill = String(payload.skill ?? "intimidation");
    const statistic = getStatistic(actor, skill);
    if (!statistic) return txError("Warning.NoStatistic", { skill });
    const requestedDC = Number(payload.dc);
    const dc =
      sender.isGM && Number.isFinite(requestedDC) && requestedDC > 0
        ? Math.trunc(requestedDC)
        : defaultDaringDC(party);
    return {
      ok: true,
      dc,
      skill,
      actorUuid: actor.uuid,
      actorName: actor.name,
      skillLabel: statistic.label ?? skill
    };
  });

  transaction("finishDaring", async (payload, { sender, party }) => {
    if (!canUserEditCrew(party, sender)) return txError("Warning.NoPermission");
    const crew = readCrew(party);
    if (crew.infamy <= crew.disrepute) return txError("Award.Daring.NoRoom");
    const actor = await actorFromUuid(payload.actorUuid);
    if (!isOfficer(party, actor)) return txError("Warning.NoMembers");
    const skill = String(payload.skill ?? "intimidation");
    const statistic = getStatistic(actor, skill);
    if (!statistic) return txError("Warning.NoStatistic", { skill });

    const degree = Math.clamp(Math.trunc(Number(payload.degree) || 0), 0, 3);
    const amount = degree === 3 ? 2 : degree === 2 ? 1 : 0;
    let granted = 0;
    if (amount > 0) {
      const grant = applyDisreputeGrant(crew, amount);
      granted = grant.gained;
      if (granted > 0) {
        crew.log = appendLog(
          crew,
          {
            type: "infamy",
            text: loc("Log.Daring", {
              amount: granted,
              reason: `${locz("Daring.Activity")}: ${actor.name}`
            })
          },
          sender.name
        );
        await persistPublicCrew(party, crew);
      }
    }

    const degreeData = degreeInfo(degree);
    try {
      await createChatCard({
        template: "infamy",
        data: {
          title: locz("Daring.Activity"),
          actorName: actor.name,
          skillLabel: statistic.label ?? skill,
          degree,
          degreeKey: degreeData.key,
          degreeLabel: degreeData.label,
          amount,
          granted,
          capped: granted < amount,
          settlement: null,
          spentTotal: 0,
          canReroll: false,
          isDisrepute: true
        },
        actor
      });
    } catch (error) {
      console.error(`${MODULE_ID} | не удалось создать карточку дерзости`, error);
    }

    return { ok: true, degree, granted, amount };
  });

  transaction("addLogNote", async (payload, { sender, party }) => {
    if (!canUserViewParty(party, sender)) return txError("Warning.NoPermission");
    const text = String(payload.text ?? "").trim().slice(0, 500);
    if (!text) return txError("Warning.InvalidValue", { field: "text" });
    const crew = readCrew(party);
    crew.log = appendLog(crew, { type: "note", text }, sender.name);
    await persistPublicCrew(party, crew);
    return { ok: true };
  });

  transaction("importCrewJournal", async (payload, { sender, party }) => {
    if (!sender.isGM) return txError("Warning.GMOnly");
    const incoming = payload.snapshot && typeof payload.snapshot === "object" ? payload.snapshot : payload;
    const crewRaw = incoming.crew && typeof incoming.crew === "object" ? incoming.crew : null;
    if (!crewRaw) return txError("Log.ImportInvalid");
    const secretsRaw =
      incoming.secrets && typeof incoming.secrets === "object"
        ? incoming.secrets
        : readSecrets(party);
    const prev = {
      crew: foundry.utils.deepClone(readCrew(party)),
      secrets: foundry.utils.deepClone(readSecrets(party))
    };
    await persistTransaction(party, {
      crew: crewRaw,
      secrets: secretsRaw,
      prev
    });
    return { ok: true };
  });
}

function secretPortOf(secrets, portId) {
  return secrets?.ports?.[portId] ?? null;
}

let registered = false;

export function registerTransactionHandlers() {
  if (registered) return;
  registered = true;
  registerHandlers();
}

/* ------------------------------ Клиентский вызов --------------------------- */

/** Выполняет транзакцию у активного ведущего. Ошибки не бросает. */
export async function runGMTransaction(action, payload = {}) {
  try {
    const result = await requestGM(action, payload);
    if (!result || typeof result !== "object") {
      return txError("Warning.TransactionFailed", { action }, "error", "empty-result");
    }
    return result;
  } catch (error) {
    console.error(`${MODULE_ID} | запрос ${action} не удался`, error);
    return txError("Warning.TransactionFailed", { action }, "error", "transport");
  }
}

export function notifyTransactionError(error) {
  if (!error) return;
  const text = error.key
    ? loc(error.key, error.data ?? {})
    : String(error.message ?? "");
  const level = ["info", "warn", "error"].includes(error.level) ? error.level : "warn";
  ui.notifications?.[level]?.(text);
}

/** Транзакция с локализованным уведомлением об ошибке. */
export async function transact(action, payload = {}, { notify = true } = {}) {
  const result = await runGMTransaction(action, payload);
  if (!result.ok) {
    if (notify) notifyTransactionError(result.error);
  }
  return result;
}

export function transactionError(key, data = {}, level = "warn") {
  return txError(key, data, level);
}
