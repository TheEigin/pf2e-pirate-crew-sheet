import { MODULE_ID, MODULE_PATH, SETTINGS } from "./constants.mjs";
import { INJURY_TABLE, injuryByKey, injuryForRoll, injuryRules } from "./data/injuries.mjs";
import { setting } from "./settings.mjs";

const CHAT_TEMPLATE = `${MODULE_PATH}/templates/chat/injury.hbs`;

const loc = (key, data) => game.i18n.format(`PCS.${key}`, data ?? {});
const locz = (key) => game.i18n.localize(`PCS.${key}`);

/** Эффекты увечий, уже висящие на актёре, по ключам таблицы. */
export function existingInjuries(actor) {
  const result = {};
  for (const item of actor?.itemTypes?.effect ?? []) {
    const data = item.getFlag(MODULE_ID, "injury");
    if (!data?.key) continue;
    result[data.key] = { item, count: Number(data.count) || 1 };
  }
  return result;
}

/** Сводка увечий для листа персонажа или карточки. */
export function injurySummary(actor) {
  const existing = existingInjuries(actor);
  return INJURY_TABLE.filter((entry) => existing[entry.key]).map((entry) => ({
    key: entry.key,
    name: locz(`Injury.${entry.key}.Name`),
    count: existing[entry.key].count,
    img: entry.img
  }));
}

function injuryEffectSource(key, count) {
  const entry = injuryByKey(key);
  const base = locz(`Injury.${key}.Name`);
  return {
    name: count > 1 ? `${base} ×${count}` : base,
    type: "effect",
    img: entry.img,
    system: {
      slug: `sns-injury-${key.toLowerCase()}`,
      description: { value: `<p>${locz(`Injury.${key}.Text`)}</p>` },
      rules: injuryRules(key, count, base),
      traits: { value: [], rarity: "common" },
      level: { value: 0 },
      duration: { value: -1, unit: "unlimited", sustained: false, expiry: null },
      tokenIcon: { show: false },
      unidentified: false
    },
    flags: { [MODULE_ID]: { injury: { key, count } } }
  };
}

/**
 * Вешает увечье на актёра. Повторные увечья того же рода копятся
 * в одном эффекте, а его правила пересчитываются заново.
 */
export async function applyInjury(actor, key) {
  const entry = injuryByKey(key);
  if (!actor || !entry) return null;
  if (entry.cosmetic) return null;

  if (!actor.isOwner && !game.user.isGM) {
    ui.notifications.warn(locz("Warning.NoPermission"));
    return null;
  }

  const existing = existingInjuries(actor)[key];
  const count = (existing?.count ?? 0) + 1;
  const source = injuryEffectSource(key, count);

  if (existing) {
    await actor.updateEmbeddedDocuments("Item", [
      {
        _id: existing.item.id,
        name: source.name,
        "system.rules": source.system.rules,
        [`flags.${MODULE_ID}.injury.count`]: count
      }
    ]);
  } else {
    await actor.createEmbeddedDocuments("Item", [source]);
  }

  ui.notifications.info(loc("Injury.Applied", { name: source.name, actor: actor.name }));
  return count;
}

/** Считает, стоит ли предложить перебросить результат. */
function overLimit(actor, key) {
  const entry = injuryByKey(key);
  if (!entry || !Number.isFinite(entry.limit)) return false;
  return (existingInjuries(actor)[key]?.count ?? 0) >= entry.limit;
}

async function postCard(actor, data) {
  const content = await foundry.applications.handlebars.renderTemplate(CHAT_TEMPLATE, data);
  return ChatMessage.create({
    content,
    speaker: ChatMessage.getSpeaker({ actor }),
    flags: { [MODULE_ID]: { injuryCard: { actorUuid: actor.uuid } } }
  });
}

/**
 * Проверка Стойкости против увечья и, если она провалена, бросок по таблице.
 * dying — значение состояния «При смерти», полученное персонажем.
 */
export async function rollInjury(actor, { dying = 1, skipSave = false, dc = null, reason = null } = {}) {
  if (!actor?.isOfType?.("creature")) {
    ui.notifications.warn(locz("Injury.NoCreature"));
    return null;
  }

  const saveDC = Number(dc) || 10 + 5 * (Math.max(1, Number(dying) || 1));

  if (!skipSave) {
    const save = actor.saves?.fortitude;
    if (!save) {
      ui.notifications.warn(locz("Injury.NoFortitude"));
      return null;
    }
    const roll = await save.roll({
      dc: { value: saveDC, label: locz("Injury.SaveLabel") },
      extraRollOptions: ["action:sns-injury"],
      label: locz("Injury.SaveLabel")
    });
    if (!roll) return null;
    if ((roll.degreeOfSuccess ?? 0) >= 2) {
      await postCard(actor, {
        actorName: actor.name,
        saved: true,
        dc: saveDC,
        total: roll.total,
        reason
      });
      return { saved: true };
    }
  }

  return rollInjuryTable(actor, { dc: saveDC, reason });
}

/** Бросок d20 по таблице боевых шрамов без проверки Стойкости. */
export async function rollInjuryTable(actor, { dc = null, reason = null } = {}) {
  const roll = await new Roll("1d20").evaluate();
  const result = roll.total;
  let entry = injuryForRoll(result);
  let escalated = false;

  // Второй умеренный порез по лицу считается тяжёлым.
  if (entry?.escalatesTo && existingInjuries(actor)[entry.key]) {
    entry = injuryByKey(entry.escalatesTo);
    escalated = true;
  }
  if (!entry) return null;

  const auto = setting(SETTINGS.injuryAutomation) && !entry.cosmetic;
  const excessive = overLimit(actor, entry.key);

  if (auto && !excessive) await applyInjury(actor, entry.key);

  await postCard(actor, {
    actorName: actor.name,
    actorUuid: actor.uuid,
    dc,
    reason,
    roll: result,
    rollHTML: await roll.render(),
    injuryKey: entry.key,
    injuryName: locz(`Injury.${entry.key}.Name`),
    injuryText: locz(`Injury.${entry.key}.Text`),
    img: entry.img,
    cosmetic: !!entry.cosmetic,
    escalated,
    excessive,
    applied: auto && !excessive,
    canApply: !entry.cosmetic && !(auto && !excessive),
    isGM: game.user.isGM
  });

  return { key: entry.key, roll: result };
}

function injuryCandidates() {
  const seen = new Set();
  const list = [];
  const add = (actor) => {
    if (!actor?.isOfType?.("creature") || seen.has(actor.id)) return;
    seen.add(actor.id);
    list.push(actor);
  };

  for (const token of canvas.tokens?.controlled ?? []) add(token.actor);
  add(game.user?.character);
  for (const member of game.actors?.party?.members ?? []) add(member);
  for (const actor of game.actors ?? []) {
    if (actor.type === "character" && actor.hasPlayerOwner) add(actor);
  }
  return list;
}

/** Диалог ручного броска: выбор актёра и значения «При смерти». */
export async function promptInjury(actor = null) {
  const candidates = injuryCandidates();
  const preselected =
    actor ??
    canvas.tokens?.controlled?.[0]?.actor ??
    game.user?.character ??
    candidates[0] ??
    null;

  if (!preselected && !candidates.length) {
    ui.notifications.warn(locz("Injury.NoTarget"));
    return null;
  }

  const options = (candidates.length ? candidates : [preselected])
    .filter(Boolean)
    .map(
      (a) =>
        `<option value="${a.id}"${a.id === preselected?.id ? " selected" : ""}>${a.name}</option>`
    )
    .join("");

  const dyingValue = Number(preselected?.getCondition?.("dying")?.value) || 1;

  const result = await foundry.applications.api.DialogV2.input({
    window: { title: locz("Injury.Title"), icon: "fa-solid fa-user-injured" },
    position: { width: 420 },
    content: `
      <p>${locz("Injury.PromptPick")}</p>
      <div class="form-group">
        <label>${locz("Field.Character")}</label>
        <select name="actorId">${options}</select>
      </div>
      <div class="form-group">
        <label>${locz("Injury.DyingValue")}</label>
        <input type="number" name="dying" value="${dyingValue}" min="0" max="4" step="1" />
      </div>
      <div class="form-group">
        <label class="checkbox">
          <input type="checkbox" name="skipSave" />
          ${locz("Injury.SkipSave")}
        </label>
      </div>`,
    ok: { label: locz("Injury.Roll"), icon: "fa-solid fa-dice-d20" }
  });
  if (!result) return null;

  const target = game.actors.get(result.actorId) ?? preselected;
  if (!target) {
    ui.notifications.warn(locz("Injury.NoTarget"));
    return null;
  }

  return rollInjury(target, {
    dying: Number(result.dying) || 1,
    skipSave: !!result.skipSave
  });
}

/** Кнопки на карточке результата в чате. */
function activateCardListeners(message, html) {
  if (!message.getFlag(MODULE_ID, "injuryCard")) return;
  for (const button of html.querySelectorAll("[data-sns-injury-action]")) {
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      const { snsInjuryAction: action, injuryKey: key, actorUuid } = button.dataset;
      const actor = await fromUuid(actorUuid);
      if (!actor) return ui.notifications.warn(locz("Injury.NoTarget"));

      if (action === "apply") {
        await applyInjury(actor, key);
        button.disabled = true;
      } else if (action === "reroll") {
        await rollInjuryTable(actor, { reason: locz("Injury.Reroll") });
      }
    });
  }
}

export function registerInjuryHooks() {
  Hooks.on("renderChatMessageHTML", (message, html) => activateCardListeners(message, html));

  // Автоматический запрос при получении состояния «При смерти».
  Hooks.on("createItem", (item) => {
    if (setting(SETTINGS.injuryVariant) !== "auto") return;
    if (game.users.activeGM !== game.user) return;
    if (item.type !== "condition" || item.slug !== "dying") return;
    const actor = item.actor;
    if (!actor?.hasPlayerOwner) return;

    const dying = Number(item.system?.value?.value) || 1;
    foundry.applications.api.DialogV2.confirm({
      window: { title: locz("Injury.Title"), icon: "fa-solid fa-user-injured" },
      content: `<p>${loc("Injury.AutoPrompt", { actor: actor.name, dc: 10 + 5 * dying })}</p>`,
      yes: { callback: () => rollInjury(actor, { dying }) },
      no: { default: true }
    });
  });
}
