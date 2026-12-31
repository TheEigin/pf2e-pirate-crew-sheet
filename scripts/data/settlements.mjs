import { levelDC } from "../constants.mjs";

/**
 * Размеры поселений и их рынки сбыта добычи.
 *
 * Спрос важнее размера: востребованный ящик в деревне на обычном успехе
 * даёт около 110%, а обычный (без спроса) товар в Порт-Периле — меньше
 * и с более высоким КС. Размер города задаёт потолок и сложность:
 * метрополис со спросом по-прежнему единственный, кто достаёт 150%.
 *
 * base — цена при броске ровно на КС;
 * cap  — абсолютный потолок при спросе (Порт-Перил = 150).
 */
export const SETTLEMENT_SIZES = {
  thorp: { base: 52, cap: 100, saleDC: -3, group: "small", slots: 1 },
  hamlet: { base: 56, cap: 106, saleDC: -2, group: "small", slots: 1 },
  village: { base: 60, cap: 112, saleDC: -1, group: "small", slots: 1 },
  smallTown: { base: 64, cap: 120, saleDC: 0, group: "medium", slots: 2 },
  largeTown: { base: 68, cap: 128, saleDC: 1, group: "medium", slots: 3 },
  smallCity: { base: 72, cap: 136, saleDC: 2, group: "large", slots: 4 },
  largeCity: { base: 76, cap: 142, saleDC: 3, group: "large", slots: 6 },
  metropolis: { base: 80, cap: 150, saleDC: 4, group: "large", slots: 8 }
};

/** +3% за очко над КС. */
const SALE_PER_POINT = 3;
const HEADROOM_NORMAL = 10;
const HEADROOM_DEMAND = 14;
const CAMPAIGN_CAP = 150;

/** Спрос — главный двигатель цены, не размер города. */
const DEMAND_BASE = 40;
const DEMAND_DC = -3;
const DEMAND_BUY = 20;
const GLUT_BASE = -14;
const GLUT_BUY = -10;
const GLUT_DC = 2;

/** Без спроса крупный рынок уже сыт — платит скромно. */
const NO_DEMAND_BASE = { small: 0, medium: -6, large: -16 };
/** Без спроса потолок города режется, чтобы 110% оставались за спросом. */
const NO_DEMAND_CAP_CUT = 28;

export const SETTLEMENT_SIZE_KEYS = Object.keys(SETTLEMENT_SIZES);

/**
 * Категории груза. Дополнение к базовым правилам: одна и та же добыча стоит
 * по-разному в зависимости от того, что именно лежит в трюме.
 *
 * dc      — поправка к сложности сбыта;
 * size    — поправка к цене (в процентных пунктах) по размеру поселения;
 * bulk    — вместимость одной единицы в трюме;
 * illegal — товар вне закона: в законопослушных портах его почти не берут.
 */
export const CARGO_CATEGORIES = {
  provisions: { dc: -2, size: { small: 10, medium: 0, large: -10 }, bulk: 50, illegal: false, icon: "fa-wheat-awn" },
  spices: { dc: 2, size: { small: -15, medium: 0, large: 15 }, bulk: 40, illegal: false, icon: "fa-mortar-pestle" },
  textiles: { dc: 0, size: { small: -5, medium: 5, large: 5 }, bulk: 50, illegal: false, icon: "fa-scroll" },
  raw: { dc: -1, size: { small: 0, medium: 5, large: 0 }, bulk: 60, illegal: false, icon: "fa-tree" },
  luxury: { dc: 4, size: { small: -25, medium: -5, large: 20 }, bulk: 25, illegal: false, icon: "fa-gem" },
  arms: { dc: 2, size: { small: -5, medium: 5, large: 5 }, bulk: 50, illegal: false, icon: "fa-hammer" },
  contraband: { dc: 5, size: { small: -10, medium: 0, large: 10 }, bulk: 40, illegal: true, icon: "fa-skull-crossbones" }
};

export const CARGO_KEYS = Object.keys(CARGO_CATEGORIES);

/**
 * Уклад порта. Определяет, какой товар здесь ценят, а какой — нет.
 *
 * cargo  — поправка к цене по категориям (в процентных пунктах);
 * dc     — общая поправка к сложности сбыта;
 * infamy — поправка к проверке «Возвысить дурную славу».
 */
export const MARKET_PROFILES = {
  pirate: {
    icon: "fa-skull-crossbones",
    dc: 0,
    infamy: 2,
    cargo: { contraband: 15, arms: 15, luxury: 10, provisions: -10 },
    cargoDC: { contraband: -7 }
  },
  merchant: {
    icon: "fa-scale-balanced",
    dc: -2,
    infamy: 0,
    cargo: { spices: 15, textiles: 15, luxury: 10, raw: 5 },
    cargoDC: {}
  },
  naval: {
    icon: "fa-anchor",
    dc: 2,
    infamy: -2,
    cargo: { arms: 25, provisions: 15, contraband: -60 },
    cargoDC: { contraband: 10 }
  },
  fishing: {
    icon: "fa-fish",
    dc: 0,
    infamy: 0,
    cargo: { provisions: -20, raw: 10 },
    cargoDC: {}
  },
  plantation: {
    icon: "fa-seedling",
    dc: 0,
    infamy: 0,
    cargo: { spices: 20, raw: 15, textiles: 10, luxury: -10 },
    cargoDC: {}
  },
  frontier: {
    icon: "fa-mountain-sun",
    dc: 2,
    infamy: 0,
    cargo: { provisions: 20, arms: 20, luxury: -20, spices: -10 },
    cargoDC: {}
  }
};

export const MARKET_PROFILE_KEYS = Object.keys(MARKET_PROFILES);

/** Ключ размера, по которому считаются цена и КС (Рикети торгует как городок). */
export function saleSizeKey({ size, marketSize } = {}) {
  if (marketSize && SETTLEMENT_SIZES[marketSize]) return marketSize;
  if (size && SETTLEMENT_SIZES[size]) return size;
  return "village";
}

/**
 * Обстоятельство к байкам в порту.
 * В деревне все знают всех; в чужом крупном городе вас не слышат.
 * Пиратские гавани штрафа размера не получают — там как раз слушают.
 */
export function infamySizeCircumstance(size, profile) {
  const group = SETTLEMENT_SIZES[size]?.group;
  if (group === "small") return 2;
  if (group === "large" && profile !== "pirate") return -2;
  return 0;
}

/**
 * Итоговые параметры сбыта и закупа одной единицы добычи.
 * КС = сложность по уровню + порт/груз/спрос (не модификаторы броска).
 * marketSize, если задан, подменяет размер только для рынка, не для славы.
 */
export function marketTerms({
  size,
  marketSize,
  profile,
  category,
  demand = [],
  glut = [],
  infamy = 0,
  favored = false,
  level = 1,
  saleDCMod = 0
}) {
  const sizeKey = saleSizeKey({ size, marketSize });
  const sizeData = SETTLEMENT_SIZES[sizeKey];
  const profileData = MARKET_PROFILES[profile] ?? null;
  const cargo = CARGO_CATEGORIES[category] ?? null;
  const demanded = demand.includes(category);
  const glutted = glut.includes(category);

  let base = sizeData.base;
  if (cargo) base += cargo.size[sizeData.group] ?? 0;
  if (profileData) base += profileData.cargo[category] ?? 0;
  if (demanded) base += DEMAND_BASE;
  else base += NO_DEMAND_BASE[sizeData.group] ?? 0;
  if (glutted) base += GLUT_BASE;
  // Со спросом встреча КС не должна сразу упираться в потолок города.
  if (demanded) base = Math.min(base, Math.max(0, sizeData.cap - 15));

  const per = SALE_PER_POINT;
  const headroom = (demanded ? HEADROOM_DEMAND : HEADROOM_NORMAL) * per;
  let max = base + headroom;

  const cityCap = demanded ? sizeData.cap : Math.max(0, sizeData.cap - NO_DEMAND_CAP_CUT);
  max = Math.min(max, cityCap);
  if (glutted) max -= 10;
  if (favored) max += 5;
  max = Math.min(Math.max(0, max), CAMPAIGN_CAP);

  if (base >= max) base = Math.max(0, max - per);
  base = Math.max(0, Math.min(base, max));
  const min = Math.max(15, Math.round(base - HEADROOM_NORMAL * per));

  let dc = levelDC(level, "normal");
  dc += sizeData.saleDC ?? 0;
  if (cargo) dc += cargo.dc ?? 0;
  if (profileData) {
    dc += profileData.dc ?? 0;
    dc += profileData.cargoDC?.[category] ?? 0;
  }
  if (demanded) dc += DEMAND_DC;
  if (glutted) dc += GLUT_DC;
  if (favored) dc -= 1;
  dc += Math.trunc(Number(saleDCMod) || 0);
  dc = Math.max(5, dc);

  let buyPercent = 100 + (profileData?.cargo[category] ?? 0);
  if (demanded) buyPercent += DEMAND_BUY;
  if (glutted) buyPercent += GLUT_BUY;
  buyPercent = Math.clamp(Math.round(buyPercent), 70, 150);
  const buyable = !(cargo?.illegal && profile === "naval");

  return {
    base,
    min,
    max,
    per,
    dc,
    buyPercent,
    buyable,
    illegal: !!cargo?.illegal
  };
}

/** Категории, у которых в порту есть спрос или затоваривание. */
export function marketKeys(port) {
  return [...new Set([...(port?.demand ?? []), ...(port?.glut ?? [])].filter(Boolean))];
}

/**
 * Процент закупа после торга.
 * На КС платят местную цену; каждое очко выше КС снижает цену на 3%, ниже — поднимает.
 */
export function buyTermsFor(terms, rollTotal) {
  if (!terms) return 0;
  const listed = Number(terms.buyPercent) || 100;
  if (rollTotal == null || rollTotal === "") return listed;
  const total = Number(rollTotal);
  if (!Number.isFinite(total)) return listed;
  const per = Number(terms.per) || 3;
  const dc = Number(terms.dc) || 0;
  const raw = listed - (total - dc) * per;
  return Math.clamp(Math.round(raw), 60, 160);
}

/** Процент от стоимости добычи: линейно от запаса итога броска над КС. */
export function saleTermsFor(terms, rollTotal) {
  if (!terms) return 0;
  if (rollTotal == null || rollTotal === "") return terms.base;
  const total = Number(rollTotal);
  if (!Number.isFinite(total)) return terms.base;
  const per = Number(terms.per) || 3;
  const dc = Number(terms.dc) || 0;
  const raw = Number(terms.base) + (total - dc) * per;
  const min = Number.isFinite(terms.min) ? terms.min : 0;
  const max = Number.isFinite(terms.max) ? terms.max : raw;
  return Math.clamp(Math.round(raw), min, max);
}
