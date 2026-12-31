import { CREW_FLAG, MODULE_ID, SETTINGS } from "./constants.mjs";
import {
  CARGO_CATEGORIES,
  CARGO_KEYS,
  MARKET_PROFILES,
  SETTLEMENT_SIZES
} from "./data/settlements.mjs";
import { SETTLEMENT_CAP, currentTitle, favoredPortSlots } from "./data/infamy.mjs";
import { setting } from "./settings.mjs";

export const MAX_LOG_ENTRIES = 200;

const SETTLEMENT_SIZE_KEYS = Object.keys(SETTLEMENT_SIZES);
const MARKET_PROFILE_KEYS = Object.keys(MARKET_PROFILES);

export const PORT_GAZETTEER_FIELDS = [
  "level",
  "traits",
  "blurb",
  "government",
  "population",
  "languages",
  "religions",
  "threats",
  "other",
  "npcs"
];

function sanitizeGazetteer(port) {
  const levelRaw = port.level;
  const level =
    levelRaw === "" || levelRaw == null
      ? ""
      : String(clampInt(levelRaw, 0, 30, 0));
  return {
    level,
    traits: String(port.traits ?? "").trim().slice(0, 200),
    blurb: String(port.blurb ?? "").trim().slice(0, 500),
    government: String(port.government ?? "").trim().slice(0, 280),
    population: String(port.population ?? "").trim().slice(0, 400),
    languages: String(port.languages ?? "").trim().slice(0, 400),
    religions: String(port.religions ?? "").trim().slice(0, 400),
    threats: String(port.threats ?? "").trim().slice(0, 500),
    other: String(port.other ?? "").trim().slice(0, 800),
    npcs: String(port.npcs ?? "").trim().slice(0, 1500),
    npcLinks: sanitizeNpcLinks(port.npcLinks),
    npcRevealed: sanitizeNpcFlags(port.npcRevealed)
  };
}

function sanitizeNpcLinks(raw) {
  const links = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return links;
  for (const [key, uuid] of Object.entries(raw)) {
    const id = String(key ?? "").trim().slice(0, 12);
    const value = String(uuid ?? "").trim().slice(0, 200);
    if (id && value) links[id] = value;
  }
  return links;
}

function sanitizeNpcFlags(raw) {
  const flags = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return flags;
  for (const [key, value] of Object.entries(raw)) {
    const id = String(key ?? "").trim().slice(0, 12);
    if (id && value === true) flags[id] = true;
  }
  return flags;
}

export function emptyPlunder() {
  return Object.fromEntries(CARGO_KEYS.map((k) => [k, 0]));
}

export function defaultCrew() {
  return {
    ship: { name: "", level: 1, hold: 500, notes: "", gallery: [], backdrop: "" },
    roster: [],
    infamy: 0,
    disrepute: 0,
    plunder: emptyPlunder(),
    crewDebt: 0,
    crewPaid: 0,
    morale: 0,
    hands: 0,
    saleDCMod: 0,
    favoredPorts: [],
    settlements: {},
    currentPort: null,
    offer: null,
    buyOffer: null,
    impositions: [],
    log: []
  };
}

function sanitizeLog(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((entry) => entry && typeof entry === "object")
    .slice(0, MAX_LOG_ENTRIES)
    .map((entry, index) => {
      const next = foundry.utils.deepClone(entry);
      const id = String(next.id ?? "").trim();
      next.id = id || `legacy-${index}-${Number(next.time) || 0}-${Number(next.worldTime) || 0}`;
      return next;
    });
}

function clampInt(value, min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Публичная часть порта: без рынка, заметок ведущего и скрытого КС. */
export function sanitizePublicPort(raw = {}, fallbackId = "") {
  const port = raw && typeof raw === "object" ? raw : {};
  const size = SETTLEMENT_SIZE_KEYS.includes(port.size) ? port.size : "smallTown";
  const profile = MARKET_PROFILE_KEYS.includes(port.profile) ? port.profile : "merchant";
  const out = {
    id: String(port.id || fallbackId || ""),
    name: String(port.name ?? "").slice(0, 120),
    size,
    profile,
    region: String(port.region ?? "").slice(0, 80),
    journalUuid: String(port.journalUuid ?? "").trim().slice(0, 200),
    catalogKey: port.catalogKey ? String(port.catalogKey) : null,
    playerNotes: String(port.playerNotes ?? "").slice(0, 2000),
    gained: clampInt(port.gained, 0, SETTLEMENT_CAP, 0),
    locked: port.locked === true,
    rumorsOpen: port.rumorsOpen === true,
    rumorDemand: [],
    rumorGlut: [],
    ...sanitizeGazetteer(port)
  };
  if (out.rumorsOpen) {
    const rumorDemand = [...new Set((Array.isArray(port.rumorDemand) ? port.rumorDemand : []).filter((key) => CARGO_KEYS.includes(key)))];
    out.rumorDemand = rumorDemand;
    out.rumorGlut = [...new Set((Array.isArray(port.rumorGlut) ? port.rumorGlut : []).filter((key) => CARGO_KEYS.includes(key) && !rumorDemand.includes(key)))];
  }
  if (SETTLEMENT_SIZE_KEYS.includes(port.marketSize)) out.marketSize = port.marketSize;
  return out;
}

function sanitizePublicOffer(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? "").trim();
  const settlementId = String(raw.settlementId ?? "").trim();
  const category = String(raw.category ?? "");
  const gold = Math.round(Number(raw.gold));
  if (!id || !settlementId || !CARGO_KEYS.includes(category)) return null;
  if (!Number.isFinite(gold) || gold < 0) return null;
  return { id, settlementId, category, gold };
}

/** Нормализует данные команды перед записью во флаг партии. */
export function sanitizePublicCrew(raw = {}) {
  const defaults = defaultCrew();
  const stored = raw && typeof raw === "object" ? raw : {};
  const shipRaw = stored.ship && typeof stored.ship === "object" ? stored.ship : {};
  const settlements = {};
  if (stored.settlements && typeof stored.settlements === "object") {
    for (const [id, port] of Object.entries(stored.settlements)) {
      if (!port || typeof port !== "object") continue;
      settlements[id] = sanitizePublicPort(port, id);
    }
  }
  const offer = sanitizePublicOffer(stored.offer);
  const buyOffer = sanitizePublicOffer(stored.buyOffer);
  const currentPort =
    stored.currentPort && Object.hasOwn(settlements, String(stored.currentPort))
      ? String(stored.currentPort)
      : null;
  const plunder = emptyPlunder();
  for (const key of CARGO_KEYS) {
    plunder[key] = clampInt(stored.plunder?.[key], 0, 1_000_000, 0);
  }
  const favoredPorts = Array.from(
    new Set(
      (Array.isArray(stored.favoredPorts) ? stored.favoredPorts : [])
        .map(String)
        .filter((id) => Object.hasOwn(settlements, id))
    )
  );
  return {
    ship: {
      name: String(shipRaw.name ?? "").slice(0, 120),
      level: Math.max(1, clampInt(shipRaw.level, 1, 99, 1)),
      hold: clampInt(shipRaw.hold, 0, 10_000_000, defaults.ship.hold),
      notes: String(shipRaw.notes ?? "").slice(0, 4000),
      gallery: Array.isArray(shipRaw.gallery) ? foundry.utils.deepClone(shipRaw.gallery) : [],
      backdrop: String(shipRaw.backdrop ?? "").slice(0, 500)
    },
    roster: Array.isArray(stored.roster) ? foundry.utils.deepClone(stored.roster) : [],
    infamy: clampInt(stored.infamy, 0, 9999, 0),
    disrepute: clampInt(stored.disrepute, 0, 9999, 0),
    plunder,
    crewDebt: clampInt(stored.crewDebt, 0, 1_000_000, 0),
    crewPaid: clampInt(stored.crewPaid, 0, 1_000_000, 0),
    morale: clampInt(stored.morale, -5, 5, 0),
    hands: clampInt(stored.hands, 0, 100_000, 0),
    saleDCMod: clampInt(stored.saleDCMod, -10, 10, 0),
    favoredPorts,
    settlements,
    currentPort,
    offer:
      offer && currentPort && offer.settlementId === currentPort && settlements[offer.settlementId]
        ? offer
        : null,
    buyOffer:
      buyOffer &&
      currentPort &&
      buyOffer.settlementId === currentPort &&
      settlements[buyOffer.settlementId]
        ? buyOffer
        : null,
    impositions: Array.isArray(stored.impositions) ? foundry.utils.deepClone(stored.impositions) : [],
    log: sanitizeLog(stored.log)
  };
}

/** Активный актёр-партия либо переданный явно. */
export function resolveParty(actor = null) {
  if (actor?.type === "party") return actor;
  return game.actors?.party ?? game.actors?.find((a) => a.type === "party") ?? null;
}

/** Данные команды (публичная часть) с подставленными значениями по умолчанию. */
export function readCrew(party) {
  const stored = party?.getFlag(MODULE_ID, CREW_FLAG) ?? {};
  const merged = foundry.utils.mergeObject(defaultCrew(), foundry.utils.deepClone(stored), {
    inplace: false
  });
  const crew = sanitizePublicCrew(merged);
  if (crew.disrepute > crew.infamy) crew.disrepute = crew.infamy;
  return crew;
}

/** Записывает публичную часть флага команды. Только ведущий. */
export async function writeCrew(party, patch) {
  if (!party) throw new Error(game.i18n.localize("PCS.Warning.NoParty"));
  if (!game.user.isGM) throw new Error(game.i18n.localize("PCS.Warning.GMOnly"));
  const current = readCrew(party);
  const next = foundry.utils.mergeObject(current, patch ?? {}, {
    inplace: false,
    applyOperators: true
  });
  return persistPublicCrew(party, sanitizePublicCrew(next));
}

export async function persistPublicCrew(party, crew) {
  if (!party) throw new Error(game.i18n.localize("PCS.Warning.NoParty"));
  if (!game.user.isGM) throw new Error(game.i18n.localize("PCS.Warning.GMOnly"));
  const Replacement = foundry.data.operators.ForcedReplacement;
  const clean = sanitizePublicCrew(crew);
  if (clean.disrepute > clean.infamy) clean.disrepute = clean.infamy;
  return party.update({
    [`flags.${MODULE_ID}.${CREW_FLAG}`]: Replacement.create(clean)
  });
}

/** Новая запись журнала (для единой записи вместе с остальными полями). */
export function appendLog(crew, entry, userName = "") {
  return [
    {
      id: foundry.utils.randomID(),
      time: Date.now(),
      worldTime: Number(game.time?.worldTime) || 0,
      user: String(userName ?? ""),
      ...entry
    },
    ...(Array.isArray(crew?.log) ? crew.log : [])
  ].slice(0, MAX_LOG_ENTRIES);
}

function localizeCalendarName(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const localized = game.i18n.localize(raw);
  return localized && localized !== raw ? localized : raw;
}

/** Внутриигровая дата: день, месяц и год, без часов. */
export function formatWorldDate(worldTime) {
  const seconds = Number(worldTime);
  if (!Number.isFinite(seconds)) return "";

  const clock = game.pf2e?.worldClock;
  if (clock?.worldCreatedOn) {
    try {
      const dt = clock.worldCreatedOn.plus({ seconds });
      const theme = clock.dateTheme;
      const yearOffset = Number(CONFIG.PF2E?.worldClock?.[theme]?.yearOffset) || 0;
      const year = dt.year + yearOffset;
      let month = dt.monthLong;
      if (theme === "AR" || theme === "IC" || theme === "AG") {
        const key = dt.setLocale("en-US").monthLong;
        const monthKey = CONFIG.PF2E?.worldClock?.AR?.Months?.[key];
        month = monthKey ? localizeCalendarName(monthKey) : month;
      }
      return `${dt.day} ${month} ${year}`.replace(/\s+/g, " ").trim();
    } catch {
      /* календарь PF2e недоступен — ниже запасной формат Foundry */
    }
  }

  const calendar = game.time?.calendar;
  if (calendar?.timeToComponents) {
    const parts = calendar.timeToComponents(seconds);
    const monthDef = calendar.months?.values?.[parts.month];
    const month = localizeCalendarName(monthDef?.name ?? monthDef?.abbreviation ?? parts.month + 1);
    const day = (Number(parts.dayOfMonth) || 0) + 1;
    return `${day} ${month} ${parts.year}`.replace(/\s+/g, " ").trim();
  }

  return "";
}

/** Дата записи журнала: внутриигровой день, иначе земная дата без часов. */
export function formatLogStamp(entry) {
  if (entry && Number.isFinite(Number(entry.worldTime))) {
    const stamp = formatWorldDate(entry.worldTime);
    if (stamp) return stamp;
  }
  const time = Number(entry?.time) || 0;
  if (!time) return "";
  return new Date(time).toLocaleDateString(game.i18n.lang, {
    day: "numeric",
    month: "long",
    year: "numeric"
  });
}

export function totalPlunder(crew) {
  return CARGO_KEYS.reduce((sum, key) => sum + (Number(crew.plunder?.[key]) || 0), 0);
}

/** Объём груза в единицах массы. */
export function plunderBulk(plunder) {
  return CARGO_KEYS.reduce(
    (sum, key) => sum + (Number(plunder?.[key]) || 0) * (CARGO_CATEGORIES[key]?.bulk ?? 50),
    0
  );
}

/** Занятый объём трюма в единицах массы. */
export function usedHold(crew) {
  return plunderBulk(crew?.plunder);
}

/** Вместимость трюма. 0 или меньше — без лимита. */
export function holdLimit(crew) {
  return Math.max(0, Number(crew?.ship?.hold) || 0);
}

/** Влезает ли указанный состав груза в трюм. */
export function plunderFitsHold(crew, nextPlunder = crew?.plunder) {
  const limit = holdLimit(crew);
  if (limit <= 0) return true;
  return plunderBulk(nextPlunder) <= limit;
}

/** Старшие офицеры: персонажи в партии PF2e. */
export function officerActors(party) {
  const list = [];
  for (const member of party?.members ?? []) {
    const actor = member?.type ? member : member?.actor;
    if (!actor) continue;
    if (actor.type === "character" || actor.isOfType?.("character")) list.push(actor);
  }
  return list;
}

/** Средний уровень старших офицеров — членов партии. */
export function averagePartyLevel(party) {
  const members = officerActors(party);
  if (members.length) {
    const total = members.reduce((sum, m) => sum + (Number(m.level) || 0), 0);
    return Math.max(1, Math.round(total / members.length));
  }
  return Math.max(1, Number(party?.level) || 1);
}

/** Высший уровень старших офицеров — уровень корабля для притязаний. */
export function highestPartyLevel(party) {
  const members = officerActors(party);
  if (members.length) {
    return Math.max(1, ...members.map((m) => Number(m.level) || 0));
  }
  return Math.max(1, Number(party?.level) || 1);
}

/** Уровень корабля равен наивысшему уровню персонажей игроков. */
export function shipLevel(party) {
  return highestPartyLevel(party);
}

/** Потолок дурной славы: кратное среднему уровню партии. */
export function infamyCap(party) {
  const multiplier = Number(setting(SETTINGS.infamyCapMultiplier)) || 0;
  if (!multiplier) return Infinity;
  return Math.max(multiplier, averagePartyLevel(party) * multiplier);
}

/** Список поселений, отсортированный по имени. */
export function settlementList(crew) {
  return Object.values(crew.settlements ?? {}).sort((a, b) =>
    String(a.name ?? "").localeCompare(String(b.name ?? ""), game.i18n?.lang || "en")
  );
}

export function getSettlement(crew, id) {
  return crew.settlements?.[id] ?? null;
}

export function currentSettlement(crew) {
  return getSettlement(crew, crew.currentPort);
}

/** Порядковый номер порта в списке излюбленных либо -1. */
export function favoredPortIndex(crew, settlementId) {
  const slots = favoredPortSlots(crew.infamy);
  const index = crew.favoredPorts.indexOf(settlementId);
  return index >= 0 && index < slots ? index : -1;
}

export function canUserEditCrew(party, user) {
  if (!user) return false;
  if (user.isGM) return true;
  if (!setting(SETTINGS.playerEdit)) return false;
  return !!party?.testUserPermission?.(user, "OBSERVER");
}

export function canUserViewParty(party, user) {
  if (!user) return false;
  if (user.isGM) return true;
  return !!party?.testUserPermission?.(user, "OBSERVER");
}

/** Может ли текущий пользователь менять показатели команды. */
export function canEditCrew(party) {
  return canUserEditCrew(party, game.user);
}

/**
 * Численность: старшие офицеры и именные NPC сверху
 * плюс безымянные матросы, которых задаёт ведущий.
 */
export function crewHeadcount(party, crew = null) {
  const data = crew ?? readCrew(party);
  const officers = officerActors(party).length;
  const namedCrew = (data.roster ?? []).length;
  const named = officers + namedCrew;
  const hands = Math.max(0, Math.trunc(Number(data.hands) || 0));
  return { officers, namedCrew, named, hands, total: named + hands };
}

/** Казна партии в золотых: PF2e хранит её в inventory.currency. */
export function partyTreasuryGold(party) {
  const currency = party?.inventory?.currency;
  const goldValue = Number(currency?.goldValue);
  if (Number.isFinite(goldValue)) return goldValue;
  const copper = Number(currency?.copperValue);
  if (Number.isFinite(copper)) return copper / 100;
  return 0;
}

export function formatTreasuryGold(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

/** Сводка состояния команды для интерфейса. */
export function crewSummary(party) {
  const crew = readCrew(party);
  const cap = infamyCap(party);
  return {
    crew,
    cap,
    title: currentTitle(crew.infamy),
    plunderTotal: totalPlunder(crew),
    usedHold: usedHold(crew),
    averageLevel: averagePartyLevel(party),
    shipLevel: highestPartyLevel(party)
  };
}
