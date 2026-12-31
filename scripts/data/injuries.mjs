/**
 * «Деревянные ноги и повязки на глаз» — таблица боевых шрамов и ампутаций.
 *
 * range   — интервал на d20;
 * limit   — сколько раз увечье вообще имеет смысл (сверх лимита предлагается перебросить);
 * per     — сколько увечий нужно накопить ради очередной ступени штрафа;
 * ability — характеристика, по которой бьёт увечье.
 */
export const INJURY_TABLE = [
  {
    key: "minorScar",
    range: [1, 5],
    img: "icons/skills/wounds/injury-stitched-flesh-red.webp",
    limit: Infinity,
    cosmetic: true
  },
  {
    key: "moderateScar",
    range: [6, 8],
    img: "icons/skills/wounds/injury-face-impact-orange.webp",
    limit: 1,
    /** Второй такой же порез считается тяжёлым — правило из первоисточника. */
    escalatesTo: "majorScar"
  },
  {
    key: "majorScar",
    range: [9, 10],
    img: "icons/skills/wounds/injury-triple-slash-bleed.webp",
    limit: Infinity
  },
  {
    key: "finger",
    range: [11, 14],
    img: "icons/skills/wounds/injury-hand-blood-red.webp",
    limit: 10,
    per: 3,
    ability: "dex"
  },
  {
    key: "wound",
    range: [15, 16],
    img: "icons/skills/wounds/blood-spurt-spray-red.webp",
    limit: 4,
    per: 1,
    ability: "con"
  },
  {
    key: "eye",
    range: [17, 17],
    img: "icons/skills/wounds/injury-eyes-blood-red.webp",
    limit: 2,
    per: 1
  },
  {
    key: "leg",
    range: [18, 18],
    img: "icons/skills/wounds/bone-broken-knee-beam.webp",
    limit: 2,
    per: 1
  },
  {
    key: "hand",
    range: [19, 19],
    img: "icons/skills/wounds/injury-pain-impaled-hand-blood.webp",
    limit: 2,
    per: 1
  },
  {
    key: "arm",
    range: [20, 20],
    img: "icons/skills/wounds/bone-broken-marrow-red.webp",
    limit: 2,
    per: 1,
    ability: "str"
  }
];

export const INJURY_KEYS = INJURY_TABLE.map((i) => i.key);

/** Навыки, завязанные на Харизме — по ним бьют шрамы на лице. */
const CHA_SKILLS = ["deception", "diplomacy", "intimidation", "performance"];

/** Запись таблицы по результату d20. */
export function injuryForRoll(result) {
  return INJURY_TABLE.find((i) => result >= i.range[0] && result <= i.range[1]) ?? null;
}

/** Запись таблицы по ключу. */
export function injuryByKey(key) {
  return INJURY_TABLE.find((i) => i.key === key) ?? null;
}

const abilityPenalty = (ability, value) => ({
  key: "ActiveEffectLike",
  mode: "add",
  path: `system.abilities.${ability}.mod`,
  value: -value
});

/**
 * Правила эффекта для увечья с учётом того, сколько таких уже накоплено.
 * count — общее число полученных увечий этого типа, включая новое.
 */
export function injuryRules(key, count = 1, label = "") {
  const entry = injuryByKey(key);
  if (!entry || entry.cosmetic) return [];
  const n = Math.max(1, Math.trunc(count) || 1);

  switch (key) {
    case "moderateScar":
      return [{ key: "FlatModifier", selector: CHA_SKILLS, type: "circumstance", value: 1, label }];
    case "majorScar":
      return [{ key: "FlatModifier", selector: CHA_SKILLS, type: "circumstance", value: -n, label }];
    case "finger": {
      const steps = Math.floor(n / entry.per);
      return steps > 0 ? [abilityPenalty("dex", steps)] : [];
    }
    case "wound":
      return [abilityPenalty("con", n)];
    case "eye":
      return [{ key: "FlatModifier", selector: "perception", type: "untyped", value: -2 * n, label }];
    case "leg":
      return [{ key: "FlatModifier", selector: "land-speed", type: "untyped", value: -10 * n, label }];
    case "hand":
      return [];
    case "arm":
      return [abilityPenalty("str", n)];
    default:
      return [];
  }
}
