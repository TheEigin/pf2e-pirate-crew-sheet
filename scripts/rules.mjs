import { SETTINGS, levelDC } from "./constants.mjs";
import { setting } from "./settings.mjs";
import { averagePartyLevel, favoredPortIndex } from "./crew.mjs";
import { CARGO_KEYS, buyTermsFor, marketTerms } from "./data/settlements.mjs";
import { catalogPort } from "./port-library.mjs";

export const INFAMY_SKILLS = ["deception", "intimidation", "performance"];

const DEGREE_KEYS = ["criticalFailure", "failure", "success", "criticalSuccess"];

const loc = (key, data) => game.i18n.format(`PCS.${key}`, data ?? {});
const locz = (key) => game.i18n.localize(`PCS.${key}`);

export function degreeInfo(degree) {
  const key = DEGREE_KEYS[degree] ?? "failure";
  return { key, label: locz(`Degree.${key}`) };
}

export function defaultInfamyDC(party) {
  return levelDC(averagePartyLevel(party), "hard");
}

export function defaultDaringDC(party) {
  return levelDC(averagePartyLevel(party), "veryHard");
}

/** Списывает добычу с любых категорий, пока не наберётся нужное число единиц. */
export function takeAnyPlunder(crew, amount) {
  const amounts = {};
  let left = Math.max(0, Math.trunc(Number(amount) || 0));
  for (const key of CARGO_KEYS) {
    if (left <= 0) break;
    const have = Number(crew.plunder?.[key]) || 0;
    const take = Math.min(have, left);
    if (take > 0) {
      amounts[key] = take;
      left -= take;
    }
  }
  return left === 0 ? amounts : null;
}

/** Статистика актёра по слагу: навык, знание или восприятие. */
export function getStatistic(actor, slug) {
  if (!actor || !slug) return null;
  if (typeof actor.getStatistic === "function") {
    const found = actor.getStatistic(slug);
    if (found) return found;
  }
  return actor.skills?.[slug] ?? null;
}

/** Все знания (Lore) актёра — среди них ищем «Коммерческие знания». */
export function loreStatistics(actor) {
  return Object.values(actor?.skills ?? {}).filter((s) => s?.lore);
}

export function isMercantileLore(stat) {
  const text = `${stat?.slug ?? ""} ${stat?.label ?? ""}`.toLowerCase();
  return /mercantile|merchant|коммерч|торгов/.test(text);
}

/** Навыки для «Сбыть добычу»: Дипломатия и Коммерческие знания. */
export function plunderStatistics(actor) {
  const list = [];
  const diplomacy = getStatistic(actor, "diplomacy");
  if (diplomacy) list.push(diplomacy);
  for (const lore of loreStatistics(actor)) {
    if (isMercantileLore(lore)) list.push(lore);
  }
  return list;
}

/** Навыки для «Возвысить дурную славу». */
export function infamyStatistics(actor) {
  return INFAMY_SKILLS.map((slug) => getStatistic(actor, slug)).filter(Boolean);
}

/** Все навыки и знания актёра, по названию. */
export function allActorSkills(actor) {
  return Object.values(actor?.skills ?? {})
    .filter((stat) => stat?.slug)
    .sort((a, b) =>
      String(a.label ?? a.slug).localeCompare(String(b.label ?? b.slug), game.i18n?.lang ?? "en")
    );
}

export function actorHasSkill(actor, slug) {
  return Boolean(getStatistic(actor, slug));
}

export function makeModifier({ slug, label, value, type }) {
  return new game.pf2e.Modifier({ slug, label, modifier: value, type });
}

export function checkTotal(roll) {
  if (roll == null) return null;
  for (const candidate of [
    roll.total,
    roll.result,
    roll.dice?.[0]?.total,
    roll.terms?.[0]?.total,
    roll.roll?.total
  ]) {
    const n = Number(candidate);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Условия сбыта одной единицы груза в выбранном порту. */
export function termsFor(party, crew, settlementId, category, { secrets = null, level } = {}) {
  const settlement = crew.settlements?.[settlementId];
  if (!settlement) return null;
  const catalog = catalogPort(settlement.catalogKey);
  const secret = secrets?.ports?.[settlementId] ?? {};
  return marketTerms({
    size: settlement.size,
    marketSize: settlement.marketSize || catalog?.marketSize,
    profile: settlement.profile,
    category,
    demand: secret.demand ?? [],
    glut: secret.glut ?? [],
    infamy: crew.infamy,
    favored: favoredPortIndex(crew, settlementId) >= 0,
    level: Number.isFinite(level) ? level : averagePartyLevel(party),
    saleDCMod: crew.saleDCMod
  });
}

/** Средняя цена сбыта: середина между минимумом и максимумом порта. */
export function averageSaleGold(party, crew, settlementId, category, { secrets = null, level } = {}) {
  const terms = termsFor(party, crew, settlementId, category, { secrets, level });
  if (!terms) return null;
  const min = Number(terms.min);
  const max = Number(terms.max);
  const percent = Math.round(((Number.isFinite(min) ? min : terms.base) + (Number.isFinite(max) ? max : terms.base)) / 2);
  const unit = Number(setting(SETTINGS.plunderValue)) || 100;
  return {
    terms,
    percent,
    gold: Math.round((unit * percent) / 100)
  };
}

/** Стоимость покупки единицы груза в порту. total — итог торга, если бросок уже был. */
export function buyUnitGold(party, crew, settlementId, category, { secrets = null, level, total = null } = {}) {
  const terms = termsFor(party, crew, settlementId, category, { secrets, level });
  if (!terms?.buyable) return null;
  const unit = Number(setting(SETTINGS.plunderValue)) || 100;
  const percent = buyTermsFor(terms, total);
  return {
    terms,
    percent,
    gold: Math.round((unit * percent) / 100)
  };
}

export { loc, locz };
