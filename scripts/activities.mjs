import { MODULE_ID } from "./constants.mjs";
import {
  favoredPortBonus,
  findImposition,
  impositionGroupBenefit,
  impositionGroupName,
  impositionGroups,
  impositionName,
  impositionTradeBonus,
  enrichImpositionText,
  shipSpellAttackMod,
  shipSpellDC
} from "./data/infamy.mjs";
import { MARKET_PROFILES, infamySizeCircumstance } from "./data/settlements.mjs";
import {
  favoredPortIndex,
  highestPartyLevel,
  readCrew,
  resolveParty,
  totalPlunder
} from "./crew.mjs";
import {
  INFAMY_SKILLS,
  checkTotal,
  degreeInfo,
  defaultDaringDC,
  defaultInfamyDC,
  getStatistic,
  infamyStatistics,
  loc,
  locz,
  makeModifier,
  plunderStatistics,
  takeAnyPlunder,
  termsFor
} from "./rules.mjs";
import { transact } from "./transactions.mjs";
import { createChatCard } from "./chat.mjs";
import { CARGO_KEYS } from "./data/settlements.mjs";

export {
  INFAMY_SKILLS,
  checkTotal,
  degreeInfo,
  defaultDaringDC,
  defaultInfamyDC,
  infamyStatistics,
  plunderStatistics,
  takeAnyPlunder,
  termsFor
};

function signed(value) {
  const n = Number(value) || 0;
  return n > 0 ? `+${n}` : String(n);
}

function partyIdOf(party) {
  const target = resolveParty(party);
  if (!target) ui.notifications.warn(locz("Warning.NoParty"));
  return target;
}

async function postThreshold(threshold) {
  if (!threshold) return;
  try {
    await createChatCard({
      template: "threshold",
      data: {
        title: impositionGroupName(
          impositionGroups().find((row) => row.key === threshold.title) ?? { key: threshold.title }
        ),
        benefit: impositionGroupBenefit(
          impositionGroups().find((row) => row.key === threshold.title) ?? { key: threshold.title }
        ),
        infamy: threshold.infamy
      }
    });
  } catch (error) {
    console.error(`${MODULE_ID} | не удалось показать порог дурной славы`, error);
  }
}

/* -------------------------------------------------------------------------- */
/*                             Дурная слава                                    */
/* -------------------------------------------------------------------------- */

/**
 * Начисляет бесчестье, не поднимая дурную славу.
 * Бесчестье не может превысить славу.
 */
export async function grantDisrepute(party, amount, { reason = "" } = {}) {
  const target = partyIdOf(party);
  if (!target) return { granted: 0 };
  const result = await transact("grantDisrepute", {
    partyId: target.id,
    amount,
    reason
  });
  return result.ok ? { granted: result.granted } : { granted: 0 };
}

/**
 * Начисляет дурную славу и бесчестье с учётом всех потолков.
 * Возвращает то, что удалось начислить на самом деле.
 */
export async function grantInfamy(party, amount, { settlementId = null, reason = "" } = {}) {
  const target = partyIdOf(party);
  if (!target) return { granted: 0, capped: true, crossed: false };
  const result = await transact("grantInfamy", {
    partyId: target.id,
    amount,
    settlementId,
    reason
  });
  if (!result.ok) return { granted: 0, capped: true, crossed: false };
  await postThreshold(result.threshold);
  return { granted: result.granted, capped: result.capped, crossed: result.crossed };
}

async function postAward(party, { icon, title, summary, reason }) {
  const crew = readCrew(party);
  try {
    await createChatCard({
      template: "award",
      data: {
        icon,
        title,
        summary,
        reason,
        infamy: crew.infamy,
        disrepute: crew.disrepute,
        plunder: totalPlunder(crew)
      }
    });
  } catch (error) {
    console.error(`${MODULE_ID} | не удалось показать награду`, error);
  }
}

function selectHTML(name, list) {
  const rows = list
    .map((o) => `<option value="${o.value}"${o.selected ? " selected" : ""}>${o.label}</option>`)
    .join("");
  return `<select name="${name}">${rows}</select>`;
}

/**
 * Исключительная дерзость: редкая награда ведущего.
 * По правилам это даёт бесчестье, а не дурную славу.
 */
export async function promptAwardInfamy(party = null) {
  const target = resolveParty(party);
  if (!target) {
    ui.notifications.warn(locz("Warning.NoParty"));
    return null;
  }
  if (!game.user.isGM) {
    ui.notifications.warn(locz("Warning.GMOnly"));
    return null;
  }

  const crew = readCrew(target);
  const room = Math.max(0, crew.infamy - crew.disrepute);
  if (!room) {
    ui.notifications.warn(locz("Award.Daring.NoRoom"));
    return null;
  }

  const result = await foundry.applications.api.DialogV2.input({
    window: { title: locz("Award.Daring.Title"), icon: "fa-solid fa-skull" },
    position: { width: 460 },
    content: `
      <p class="hint">${loc("Award.Daring.Hint", { party: target.name, room })}</p>
      <div class="form-group">
        <label>${locz("Award.Amount")}</label>
        <input type="number" name="amount" value="1" min="1" step="1" data-dtype="Number" />
      </div>
      <div class="form-group">
        <label>${locz("Award.Reason")}</label>
        <input type="text" name="reason" placeholder="${locz("Award.Daring.ReasonPh")}" />
      </div>`,
    ok: { label: locz("Award.Give"), icon: "fa-solid fa-plus" }
  });
  if (!result) return null;

  const amount = Math.max(1, Math.trunc(Number(result.amount) || 0));
  const { granted: gained } = await grantDisrepute(target, amount, {
    reason: result.reason || locz("Award.Daring.Title")
  });
  if (!gained) {
    ui.notifications.warn(locz("Award.Daring.NoRoom"));
    return null;
  }

  await postAward(target, {
    icon: "fa-skull",
    title: locz("Award.Daring.Title"),
    summary: loc("Award.Daring.Summary", { amount: gained, party: target.name }),
    reason: result.reason
  });

  foundry.applications.instances.get(`sns-ship-manager-${target.id}`)?.render(false);
  return { granted: gained };
}

/** Диалог ведущего: положить добычу в трюм партии. */
export async function promptAwardPlunder(party = null) {
  const target = resolveParty(party);
  if (!target) {
    ui.notifications.warn(locz("Warning.NoParty"));
    return null;
  }
  if (!game.user.isGM) {
    ui.notifications.warn(locz("Warning.GMOnly"));
    return null;
  }

  const categories = CARGO_KEYS.map((key) => ({
    value: key,
    label: locz(`Cargo.${key}.Name`)
  }));

  const result = await foundry.applications.api.DialogV2.input({
    window: { title: locz("Award.Plunder.Title"), icon: "fa-solid fa-sack-dollar" },
    position: { width: 420 },
    content: `
      <p class="hint">${loc("Award.Plunder.Hint", { party: target.name })}</p>
      <div class="form-group">
        <label>${locz("Field.Cargo")}</label>
        ${selectHTML("category", categories)}
      </div>
      <div class="form-group">
        <label>${locz("Award.Amount")}</label>
        <input type="number" name="amount" value="1" min="1" step="1" data-dtype="Number" />
      </div>
      <div class="form-group">
        <label>${locz("Award.Reason")}</label>
        <input type="text" name="reason" placeholder="${locz("Award.ReasonPh")}" />
      </div>`,
    ok: { label: locz("Award.Give"), icon: "fa-solid fa-plus" }
  });
  if (!result) return null;

  const amount = Math.max(1, Math.trunc(Number(result.amount) || 0));
  const stowed = await adjustPlunder(target, result.category, amount, {
    reason: result.reason || locz("Award.Plunder.Title")
  });
  if (!stowed) return null;

  await postAward(target, {
    icon: "fa-sack-dollar",
    title: locz("Award.Plunder.Title"),
    summary: loc("Award.Plunder.Summary", {
      amount,
      category: locz(`Cargo.${result.category}.Name`),
      party: target.name
    }),
    reason: result.reason
  });

  foundry.applications.instances.get(`sns-ship-manager-${target.id}`)?.render(false);
  return { category: result.category, amount };
}

/** Строки бонусов к байкам: излюбленный порт, уклад, размер и добыча. */
export function infamyModifierRows(crew, settlementId, spentTotal = 0) {
  const settlement = crew.settlements?.[settlementId];
  const portIndex = favoredPortIndex(crew, settlementId);
  const favored = portIndex >= 0 ? favoredPortBonus(crew.infamy, portIndex) : 0;
  const profileBonus = MARKET_PROFILES[settlement?.profile]?.infamy ?? 0;
  const sizeCircum = infamySizeCircumstance(settlement?.size, settlement?.profile);
  const spent = Math.max(0, Math.trunc(Number(spentTotal) || 0));
  return [
    { key: "favored", label: locz("Infamy.FavoredPort"), value: favored },
    {
      key: "profile",
      label: settlement?.profile ? locz(`Market.${settlement.profile}.Name`) : locz("Field.Profile"),
      value: profileBonus
    },
    {
      key: "size",
      label: locz(sizeCircum < 0 ? "Infamy.LargePort" : sizeCircum > 0 ? "Infamy.SmallPort" : "Infamy.PortSize"),
      value: sizeCircum
    },
    {
      key: "plunder",
      label: loc("Infamy.PlunderBonus", { count: spent }),
      value: spent * 2
    }
  ];
}

function infamyModifiers(crew, settlementId, spentTotal = 0) {
  const settlement = crew.settlements?.[settlementId];
  const modifiers = [];
  if (spentTotal > 0) {
    modifiers.push(
      makeModifier({
        slug: "sns-plunder",
        label: loc("Infamy.PlunderBonus", { count: spentTotal }),
        value: spentTotal * 2,
        type: "item"
      })
    );
  }
  const portIndex = favoredPortIndex(crew, settlementId);
  const favored = portIndex >= 0 ? favoredPortBonus(crew.infamy, portIndex) : 0;
  if (favored > 0) {
    modifiers.push(
      makeModifier({
        slug: "sns-favored-port",
        label: locz("Infamy.FavoredPort"),
        value: favored,
        type: "status"
      })
    );
  }
  const profileBonus = MARKET_PROFILES[settlement?.profile]?.infamy ?? 0;
  if (profileBonus) {
    modifiers.push(
      makeModifier({
        slug: "sns-port-mood",
        label: locz(`Market.${settlement.profile}.Name`),
        value: profileBonus,
        type: "circumstance"
      })
    );
  }
  const sizeCircum = infamySizeCircumstance(settlement?.size, settlement?.profile);
  if (sizeCircum) {
    modifiers.push(
      makeModifier({
        slug: "sns-port-size",
        label: locz(sizeCircum > 0 ? "Infamy.SmallPort" : "Infamy.LargePort"),
        value: sizeCircum,
        type: "circumstance"
      })
    );
  }
  return modifiers;
}

async function rollInfamyCheck(actor, skill, { targetDC, spentTotal = 0, party, settlementId, label }) {
  const statistic = getStatistic(actor, skill);
  if (!statistic) return { statistic: null, roll: null };
  const crew = readCrew(party);
  const modifiers = infamyModifiers(crew, settlementId, spentTotal);
  const roll = await statistic.roll({
    dc: { value: targetDC, visible: game.user.isGM },
    label,
    modifiers,
    extraRollOptions: ["action:sns-influence-infamy", "downtime"],
    traits: ["downtime"]
  });
  return { statistic, roll };
}

/**
 * Деятельность «Возвысить дурную славу»: проверка Обмана, Запугивания
 * или Выступления перед толпой в порту. Добыча списывается до броска.
 */
export async function influenceInfamy({
  party,
  actor,
  skill = "performance",
  settlementId = null,
  dc = null,
  plunderSpent = {}
}) {
  const target = partyIdOf(party);
  if (!target) return null;
  if (!actor) {
    ui.notifications.warn(locz("Warning.NoMembers"));
    return null;
  }

  const begin = await transact("beginInfamy", {
    partyId: target.id,
    actorUuid: actor.uuid,
    skill,
    settlementId,
    dc,
    spend: plunderSpent ?? {}
  });
  if (!begin.ok) return null;

  let roll = null;
  try {
    ({ roll } = await rollInfamyCheck(actor, begin.skill, {
      targetDC: begin.dc,
      spentTotal: begin.spentTotal,
      party: target,
      settlementId: begin.settlementId,
      label: locz("Infamy.Activity")
    }));
  } catch (error) {
    console.error(`${MODULE_ID} | бросок дурной славы не удался`, error);
    await transact("cancelInfamy", { partyId: target.id, token: begin.token });
    return null;
  }
  if (!roll) {
    await transact("cancelInfamy", { partyId: target.id, token: begin.token });
    return null;
  }

  const degree = roll.degreeOfSuccess ?? 0;
  const finish = await transact("finishInfamy", {
    partyId: target.id,
    token: begin.token,
    cardId: begin.cardId,
    degree
  });
  if (!finish.ok) return null;
  await postThreshold(finish.threshold);
  return { degree: finish.degree, granted: finish.granted };
}

/**
 * Деятельность «Исключительная дерзость»: очень высокий КС, только бесчестье.
 */
export async function attemptDaring({ party, actor, skill = "intimidation", dc = null }) {
  const target = partyIdOf(party);
  if (!target) return null;
  if (!actor) {
    ui.notifications.warn(locz("Warning.NoMembers"));
    return null;
  }

  const prep = await transact("prepareDaring", {
    partyId: target.id,
    actorUuid: actor.uuid,
    skill,
    dc
  });
  if (!prep.ok) return null;

  const statistic = getStatistic(actor, prep.skill);
  if (!statistic) {
    ui.notifications.warn(loc("Warning.NoStatistic", { skill: prep.skill }));
    return null;
  }

  const roll = await statistic.roll({
    dc: { value: prep.dc, visible: game.user.isGM },
    label: locz("Daring.Activity"),
    extraRollOptions: ["action:sns-exceptional-daring", "downtime"],
    traits: ["downtime"]
  });
  if (!roll) return null;

  const degree = roll.degreeOfSuccess ?? 0;
  const finish = await transact("finishDaring", {
    partyId: target.id,
    actorUuid: actor.uuid,
    skill: prep.skill,
    degree
  });
  if (!finish.ok) return null;
  return { degree: finish.degree, granted: finish.granted };
}

/** Провал проверки дурной славы: 3 добычи за немедленный переброс. */
export async function rerollInfamy(message) {
  const flag = message?.getFlag?.(MODULE_ID, "infamyCard");
  if (!flag?.cardId || flag.rerolled === true) return null;
  const flagged = flag.partyId ? game.actors.get(flag.partyId) : null;
  const party = flagged ?? partyIdOf();
  if (!party) return null;

  const begin = await transact("beginInfamyReroll", {
    partyId: party.id,
    cardId: flag.cardId
  });
  if (!begin.ok) return null;

  const actor = await fromUuid(begin.actorUuid).catch(() => null);
  if (!actor) {
    await transact("cancelInfamyReroll", { partyId: party.id, token: begin.token });
    return null;
  }

  let roll = null;
  try {
    ({ roll } = await rollInfamyCheck(actor, begin.skill, {
      targetDC: begin.dc,
      spentTotal: 0,
      party,
      settlementId: begin.settlementId,
      label: locz("Infamy.Reroll")
    }));
  } catch (error) {
    console.error(`${MODULE_ID} | переброс дурной славы не удался`, error);
    await transact("cancelInfamyReroll", { partyId: party.id, token: begin.token });
    return null;
  }
  if (!roll) {
    await transact("cancelInfamyReroll", { partyId: party.id, token: begin.token });
    return null;
  }

  const degree = roll.degreeOfSuccess ?? 0;
  const finish = await transact("finishInfamyReroll", {
    partyId: party.id,
    token: begin.token,
    cardId: begin.cardId,
    degree,
    messageId: message.id ?? null
  });
  if (!finish.ok) return null;
  await postThreshold(finish.threshold);
  return { degree: finish.degree, granted: finish.granted };
}

/* -------------------------------------------------------------------------- */
/*                                  Добыча                                     */
/* -------------------------------------------------------------------------- */

/** Списывает указанные единицы добычи из трюма. */
export async function spendPlunder(party, amounts, { reason = "" } = {}) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("spendPlunder", {
    partyId: target.id,
    amounts,
    reason
  });
  return !!result.ok;
}

/** Меняет количество добычи в трюме на delta. */
export async function adjustPlunder(party, category, delta, { reason = "" } = {}) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("adjustPlunder", {
    partyId: target.id,
    category,
    delta,
    reason
  });
  return !!result.ok;
}

/**
 * Деятельность «Сбыть добычу»: один день отдыха ради одной единицы груза.
 */
export async function sellPlunder({ party, actor, category, settlementId, skill = "diplomacy", dc = null }) {
  const target = partyIdOf(party);
  if (!target) return null;
  if (!actor) {
    ui.notifications.warn(locz("Warning.NoMembers"));
    return null;
  }

  const prep = await transact("prepareSale", {
    partyId: target.id,
    actorUuid: actor.uuid,
    category,
    settlementId,
    skill,
    dc
  });
  if (!prep.ok) return null;

  const statistic = getStatistic(actor, prep.skill);
  if (!statistic) {
    ui.notifications.warn(loc("Warning.NoStatistic", { skill: prep.skill }));
    return null;
  }

  const crew = readCrew(target);
  const modifiers = [];
  const saleBonus = impositionTradeBonus(crew.infamy, "sale");
  if (saleBonus) {
    modifiers.push(
      makeModifier({
        slug: `sns-sale-${saleBonus.key}`,
        label: saleBonus.label,
        value: saleBonus.value,
        type: "status"
      })
    );
  }

  let fromCallback = null;
  const roll = await statistic.roll({
    dc: { value: prep.dc, visible: game.user.isGM },
    label: locz("Plunder.Activity"),
    modifiers,
    extraRollOptions: ["action:sns-sell-plunder", "downtime"],
    traits: ["downtime"],
    callback: (rolled) => {
      fromCallback = rolled;
    }
  });
  if (!roll && fromCallback == null) return null;

  const total = checkTotal(fromCallback) ?? checkTotal(roll);
  const finish = await transact("finishSale", {
    partyId: target.id,
    settlementId: prep.settlementId,
    category: prep.category,
    actorUuid: actor.uuid,
    skill: prep.skill,
    total
  });
  if (!finish.ok) return null;
  return {
    gold: finish.offer.gold,
    category: finish.offer.category,
    settlementId: finish.offer.settlementId
  };
}

/** Продажа ещё одной единицы по действующему предложению (только его категория). */
export async function sellAtLastOffer({ party, category = null, messageId = null } = {}) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("acceptSale", {
    partyId: target.id,
    category,
    messageId
  });
  return !!result.ok;
}

/** Сжечь день на новых знакомцев и забыть прошлую цену. */
export async function clearSaleOffer(party) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("clearSaleOffer", { partyId: target.id });
  if (result.ok && result.cleared) ui.notifications.info(locz("Plunder.OfferCleared"));
  return !!result.ok;
}

/** Продажа ведущим без броска: цена задаётся вручную, по умолчанию средняя. */
export async function sellDirect(party, { category, count = 1, gold } = {}) {
  const target = partyIdOf(party);
  if (!target) return false;
  if (!game.user.isGM) {
    ui.notifications.warn(locz("Warning.GMOnly"));
    return false;
  }
  const result = await transact("sellDirect", {
    partyId: target.id,
    category,
    count,
    gold
  });
  return !!result.ok;
}

/** Ведущий покупает без броска, по названной цене за единицу. */
export async function buyDirect(party, { category, count = 1, gold } = {}) {
  const target = partyIdOf(party);
  if (!target) return false;
  if (!game.user.isGM) {
    ui.notifications.warn(locz("Warning.GMOnly"));
    return false;
  }
  const result = await transact("buyPlunder", {
    partyId: target.id,
    category,
    count,
    gold,
    direct: true
  });
  return !!result.ok;
}

/** Купить добычу по местной цене порта. */
export async function buyPlunder(party, category, count, { reason = "", total = null, actor = null, skill = "" } = {}) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("buyPlunder", {
    partyId: target.id,
    category,
    count,
    total,
    actorUuid: actor?.uuid ?? "",
    skill
  });
  return !!result.ok;
}

/** Закуп с торгом: бросок, затем карточка в чате с кнопкой принятия. */
export async function bargainBuyPlunder({ party, actor, category, skill = "diplomacy" }) {
  const target = partyIdOf(party);
  if (!target) return false;
  if (!actor) {
    ui.notifications.warn(locz("Warning.NoMembers"));
    return false;
  }

  const prep = await transact("prepareBuy", {
    partyId: target.id,
    actorUuid: actor.uuid,
    category,
    settlementId: readCrew(target).currentPort,
    skill
  });
  if (!prep.ok) return false;

  const statistic = getStatistic(actor, prep.skill);
  if (!statistic) {
    ui.notifications.warn(loc("Warning.NoStatistic", { skill: prep.skill }));
    return false;
  }

  const crew = readCrew(target);
  const modifiers = [];
  const buyBonus = impositionTradeBonus(crew.infamy, "buy");
  if (buyBonus) {
    modifiers.push(
      makeModifier({
        slug: `sns-buy-${buyBonus.key}`,
        label: buyBonus.label,
        value: buyBonus.value,
        type: "status"
      })
    );
  }

  let fromCallback = null;
  const roll = await statistic.roll({
    dc: { value: prep.dc, visible: game.user.isGM },
    label: locz("Plunder.Buy"),
    modifiers,
    extraRollOptions: ["action:sns-buy-plunder"],
    callback: (rolled) => {
      fromCallback = rolled;
    }
  });
  if (!roll && fromCallback == null) return false;

  const total = checkTotal(fromCallback) ?? checkTotal(roll);
  const finish = await transact("finishBuy", {
    partyId: target.id,
    category: prep.category,
    actorUuid: actor.uuid,
    skill: prep.skill,
    total
  });
  return !!finish.ok;
}

/** Купить ещё одну единицу по действующей цене закупа. */
export async function buyAtLastOffer({ party, messageId = null } = {}) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("acceptBuy", {
    partyId: target.id,
    messageId
  });
  return !!result.ok;
}

/** Сбросить цену закупа, чтобы торговаться заново. */
export async function clearBuyOffer(party) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("clearBuyOffer", { partyId: target.id });
  if (result.ok && result.cleared) ui.notifications.info(locz("Plunder.BuyOfferCleared"));
  return !!result.ok;
}

/** Выплата доли команде любыми категориями добычи. */
export async function payCrew(party, amounts) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("payCrew", { partyId: target.id, amounts });
  return !!result.ok;
}

/* -------------------------------------------------------------------------- */
/*                                Притязания                                   */
/* -------------------------------------------------------------------------- */

/** Покупает притязание за бесчестье. */
export async function buyImposition(party, key) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("buyImposition", { partyId: target.id, key });
  if (!result.ok) return false;

  const imposition = findImposition(result.key ?? key);
  if (imposition) {
    const name = impositionName(imposition);
    try {
      await createChatCard({
        template: "imposition",
        data: {
          name,
          text: await enrichImpositionText(imposition),
          cost: result.cost,
          tier: impositionGroupName(
            impositionGroups().find((row) => row.key === imposition.tier) ?? { key: imposition.tier }
          ),
          icon: imposition.icon,
          remaining: result.remaining
        }
      });
    } catch (error) {
      console.error(`${MODULE_ID} | не удалось показать притязание`, error);
    }
  }
  return true;
}

/** Ручная правка показателей команды. */
export async function adjustScores(party, { infamy = 0, disrepute = 0, reason = "" } = {}) {
  const target = partyIdOf(party);
  if (!target) return false;
  const result = await transact("adjustScores", {
    partyId: target.id,
    infamy,
    disrepute,
    reason
  });
  return !!result.ok;
}

/** Жертвоприношение на пороге «Презренный»: 1d3 бесчестья. */
export async function sacrificeForDisrepute(party) {
  const target = partyIdOf(party);
  if (!target) return null;
  const result = await transact("sacrifice", { partyId: target.id });
  return result.ok ? result.gained : null;
}

/* -------------------------------------------------------------------------- */
/*                             Корабельные заклинания                          */
/* -------------------------------------------------------------------------- */

const SHIP_SAVE_ICONS = {
  fortitude: "fa-heart-pulse",
  reflex: "fa-person-running",
  will: "fa-brain"
};

async function enrichHTML(markup) {
  const editor = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
  if (!editor?.enrichHTML) return markup;
  return editor.enrichHTML(markup, { async: true, documents: true, rolls: true });
}

/** Кладёт корабельный КС в чат — враги бросают спасбросок с карточки. */
export async function rollShipSpellSave(party, save) {
  const slug = String(save ?? "");
  if (!["fortitude", "reflex", "will"].includes(slug)) return null;
  const dc = shipSpellDC(highestPartyLevel(party), readCrew(party).infamy);
  const originName = party?.name || locz("ShipManager.Title");
  const checkName = originName.replace(/[[\]|]/g, "");
  const enriched = await enrichHTML(
    `@Check[${slug}|dc:${dc}|showDC:all|traits:spell,magical|name:${checkName}]`
  );
  const check = enriched instanceof HTMLElement ? enriched.outerHTML : String(enriched ?? "");
  return createChatCard({
    template: "spell-save",
    data: {
      icon: SHIP_SAVE_ICONS[slug] ?? "fa-dice-d20",
      title: loc("Infamy.ImpositionSpellSave", { name: originName, dc }),
      check
    },
    actor: party
  });
}

/** Атака заклинания корабля: 1d20 + владение кастера + уровень + ранг репутации. */
export async function rollShipSpellAttack(party, _event = null) {
  const level = highestPartyLevel(party);
  const bonus = shipSpellAttackMod(level, readCrew(party).infamy);
  const roll = await new Roll(`1d20 + ${bonus}`).evaluate();
  const target = game.user.targets.first()?.actor ?? null;
  const ac = Number(target?.armorClass?.value ?? target?.system?.attributes?.ac?.value);
  let flavor = loc("Infamy.ImpositionSpellAttackFlavor", {
    name: party?.name || locz("ShipManager.Title"),
    bonus: signed(bonus)
  });
  if (target && Number.isFinite(ac)) {
    const total = Number(roll.total) || 0;
    const degree = total >= ac + 10 ? 3 : total >= ac ? 2 : total <= ac - 10 ? 0 : 1;
    flavor += ` — ${target.name} (${loc("Infamy.AgainstAC", { ac })}): ${degreeInfo(degree).label}`;
  }

  await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor: party }),
    flavor: `<strong>${flavor}</strong>`
  });
  return roll;
}
