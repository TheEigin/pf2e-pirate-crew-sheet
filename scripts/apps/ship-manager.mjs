import { MODULE_ID, MODULE_PATH, SETTINGS } from "../constants.mjs";
import {
  IMPOSITION_ICONS,
  SETTLEMENT_CAP,
  allImpositions,
  currentTitle,
  currentTitleLabel,
  downloadImpositions,
  favoredPortSlots,
  importImpositionPayload,
  infamyRank,
  infamyTrack,
  importImpositionFile,
  impositionCost,
  impositionGroupBenefit,
  impositionGroupName,
  impositionGroups,
  impositionName,
  impositionSacrificeGroup,
  impositionSacrificeUnlocked,
  impositionText,
  impositionUnlocked,
  enrichImpositionText,
  removeImposition,
  removeImpositionGroup,
  saveImposition,
  saveImpositionGroup,
  shipSpellAttackMod,
  shipSpellDC,
  shipSpellProficiency
} from "../data/infamy.mjs";
import {
  CARGO_CATEGORIES,
  CARGO_KEYS,
  MARKET_PROFILE_KEYS,
  MARKET_PROFILES,
  SETTLEMENT_SIZE_KEYS,
  SETTLEMENT_SIZES,
  infamySizeCircumstance,
  saleSizeKey
} from "../data/settlements.mjs";
import {
  averagePartyLevel,
  canEditCrew,
  canUserViewParty,
  crewHeadcount,
  formatLogStamp,
  formatTreasuryGold,
  highestPartyLevel,
  infamyCap,
  officerActors,
  PORT_GAZETTEER_FIELDS,
  partyTreasuryGold,
  persistPublicCrew,
  readCrew,
  resolveParty,
  totalPlunder,
  usedHold,
  writeCrew
} from "../crew.mjs";
import { readSecrets, secretPort, updatePortSecrets, removePortSecrets } from "../secrets.mjs";
import {
  defaultDaringDC,
  defaultInfamyDC,
  allActorSkills,
  infamyStatistics,
  plunderStatistics,
  averageSaleGold,
  buyUnitGold,
  termsFor
} from "../rules.mjs";
import { transact, notifyTransactionError } from "../transactions.mjs";
import { onPartyRefresh } from "../socket.mjs";
import {
  bargainBuyPlunder,
  buyAtLastOffer,
  buyDirect,
  buyImposition,
  clearBuyOffer,
  clearSaleOffer,
  payCrew,
  infamyModifierRows,
  influenceInfamy,
  attemptDaring,
  promptAwardInfamy,
  promptAwardPlunder,
  rerollInfamy,
  sacrificeForDisrepute,
  sellAtLastOffer,
  sellDirect,
  sellPlunder,
  rollShipSpellAttack,
  rollShipSpellSave
} from "../activities.mjs";
import {
  addCatalogRegion,
  addPortsToCrew,
  allCatalogPorts,
  catalogPort,
  catalogRegionOptions,
  downloadPorts,
  hideCatalogPort,
  importPortFile,
  isCoreRegion,
  moveCatalogPort,
  portsFromCrew,
  readCatalogConfig,
  regionLabel,
  removeCatalogRegion,
  reorderRegions,
  restoreHiddenPorts,
  restoreHiddenRegions,
  setPortRegion,
  setRegionHidden,
  setRegionLabel
} from "../port-library.mjs";
import { promptInjury } from "../injury.mjs";
import { setting } from "../settings.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const locz = (key) => game.i18n.localize(`PCS.${key}`);
const loc = (key, data) => game.i18n.format(`PCS.${key}`, data ?? {});

function signedMod(value) {
  const n = Number(value?.mod ?? value?.value ?? value) || 0;
  return n >= 0 ? `+${n}` : String(n);
}

/** Опции <select> из списка ключей и префикса локализации. */
function options(keys, prefix, selected) {
  return keys.map((key) => ({
    value: key,
    label: locz(`${prefix}.${key}.Name`),
    selected: key === selected
  }));
}

function signedBonus(value) {
  const n = Math.trunc(Number(value) || 0);
  if (!n) return "";
  return n > 0 ? `+${n}` : String(n);
}

function selectHTML(name, list, { blank = null } = {}) {
  const rows = list
    .map(
      (o) =>
        `<option value="${o.value}"${o.selected ? " selected" : ""}${o.disabled ? " disabled" : ""}>${o.label}</option>`
    )
    .join("");
  const empty = blank ? `<option value="">${blank}</option>` : "";
  return `<select name="${name}">${empty}${rows}</select>`;
}

function parseCatalogDrag(event) {
  const raw =
    event.dataTransfer?.getData("text/sns-catalog") ||
    event.dataTransfer?.getData("text/plain") ||
    "";
  if (!raw) {
    const data = dragEventData(event);
    return data?.sns ? data : null;
  }
  try {
    const data = JSON.parse(raw);
    return data?.sns ? data : null;
  } catch {
    return null;
  }
}

function dragEventData(event) {
  try {
    return (
      foundry.applications.ux.TextEditor?.implementation?.getDragEventData?.(event) ??
      foundry.applications.ux.TextEditor?.getDragEventData?.(event) ??
      JSON.parse(event.dataTransfer?.getData("text/plain") || "{}")
    );
  } catch {
    return {};
  }
}

function isJournalDocument(doc) {
  return doc?.documentName === "JournalEntry" || doc?.documentName === "JournalEntryPage";
}

async function openLinkedJournal(uuid) {
  const doc = await fromUuid(uuid).catch(() => null);
  if (!doc || !isJournalDocument(doc)) {
    ui.notifications.warn(locz("Ports.JournalMissing"));
    return;
  }
  if (doc.documentName === "JournalEntryPage") {
    const journal = doc.parent;
    if (!journal?.sheet) {
      ui.notifications.warn(locz("Ports.JournalMissing"));
      return;
    }
    await journal.sheet.render({ force: true, pageId: doc.id });
    return;
  }
  await doc.sheet?.render(true);
}

function skillOptionLabel(stat) {
  return `${stat.label ?? stat.slug} (${signedMod(stat)})`;
}

function actorSkillPickerHTML(members) {
  const actors = members.map((member, index) => ({
    value: member.id,
    label: member.name,
    selected: index === 0
  }));
  return `
    <div class="form-group"><label>${locz("Field.Character")}</label>${selectHTML("actorId", actors)}</div>
    <div class="form-group"><label>${locz("Field.Skill")}</label><select name="skill"></select></div>`;
}

function fillSkillSelect(select, actor, suggestedFn, keep = "") {
  const suggested = suggestedFn(actor);
  const suggestedSlugs = new Set(suggested.map((stat) => stat.slug));
  const rest = allActorSkills(actor).filter((stat) => !suggestedSlugs.has(stat.slug));
  const option = (stat) =>
    `<option value="${foundry.utils.escapeHTML(stat.slug)}">${foundry.utils.escapeHTML(skillOptionLabel(stat))}</option>`;
  const group = (label, list) =>
    list.length
      ? `<optgroup label="${foundry.utils.escapeHTML(label)}">${list.map(option).join("")}</optgroup>`
      : "";
  const keepAvailable = [...suggested, ...rest].some((stat) => stat.slug === keep);
  const selectedKeep = keepAvailable ? keep : "";
  select.innerHTML =
    group(locz("Field.SuggestedSkills"), suggested.map((stat) => stat)) +
    group(locz("Field.OtherSkills"), rest);
  if (selectedKeep) select.value = selectedKeep;
  else if (suggested[0]) select.value = suggested[0].slug;
  else if (rest[0]) select.value = rest[0].slug;
}

function bindActorSkillPicker(dialog, members, suggestedFn) {
  const actorSelect = dialog.element.querySelector('[name="actorId"]');
  const skillSelect = dialog.element.querySelector('[name="skill"]');
  if (!actorSelect || !skillSelect) return;
  const fill = () => {
    const actor = members.find((member) => member.id === actorSelect.value) ?? members[0];
    fillSkillSelect(skillSelect, actor, suggestedFn, skillSelect.value);
  };
  actorSelect.addEventListener("change", fill);
  fill();
}

function membersHaveSkills(members) {
  return members.some((member) => allActorSkills(member).length);
}

const STALE_GAZETTEER = {
  ganagsau: {
    blurb: "Храм королевы пиратов",
    other: "Острова канбиалов"
  }
};

function gazetteerValue(port, catalog, field) {
  const own = String(port?.[field] ?? "").trim();
  const stale = STALE_GAZETTEER[port?.catalogKey]?.[field];
  if (own && own !== stale) return own;
  return String(catalog?.[field] ?? "").trim();
}

function modifierPreviewHTML(rows) {
  const items = rows
    .map(
      (row) =>
        `<li><span>${foundry.utils.escapeHTML(row.label)}</span><strong>${signedMod(row.value)}</strong></li>`
    )
    .join("");
  const total = rows.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
  return `<fieldset class="sns-mod-preview">
    <legend>${locz("Infamy.Modifiers")}</legend>
    <ul>${items}</ul>
    <p><strong>${locz("Infamy.ModifierTotal")}: ${signedMod(total)}</strong></p>
  </fieldset>`;
}

const GAZETTEER_FACT_FIELDS = ["government", "population", "languages", "religions", "threats"];

function gazetteerRows(port, catalog = null) {
  return GAZETTEER_FACT_FIELDS.map((field) => ({
    key: field,
    label: locz(`Ports.Gazetteer.${field[0].toUpperCase()}${field.slice(1)}`),
    value: gazetteerValue(port, catalog, field)
  })).filter((row) => row.value);
}

function settlementTraitChips(traits) {
  const text = String(traits ?? "").trim();
  if (!text) return [];
  const match = text.match(/^(хн|нз|н|пн|пз|зн|хз|нейтральный|нейтрал)\s+(.+)$/i);
  if (match) return [match[1].toLocaleUpperCase("ru"), match[2]];
  return text.split(/\s*[,;/]\s*/).filter(Boolean);
}

function parsePortNpcs(text) {
  return String(text ?? "")
    .split(";")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const name = line.split(/\s*[\(\-–—]/)[0].trim() || line;
      const detail = line.slice(name.length).trim().replace(/^[\-–—]\s*/, "");
      return { key: String(index), line, name, detail };
    });
}

function actorTypeLabel(actor) {
  return game.i18n.localize(CONFIG.Actor?.typeLabels?.[actor.type] ?? actor.type);
}

function shortActorName(name) {
  return String(name ?? "")
    .replace(/\s*\((?:Level|ур\.?|lvl\.?)\s*\d+\)\s*$/i, "")
    .trim();
}

function toSheetUrl(path) {
  const raw = String(path ?? "").trim().replace(/\\/g, "/");
  if (!raw) return "";
  if (/^(?:https?:|data:|blob:)/i.test(raw)) return raw;
  const stripped = raw.replace(/^\/+/, "");
  return foundry.utils.getRoute?.(stripped) ?? `/${stripped}`;
}

function rumorTags(demand, glut) {
  const rumors = [];
  for (const key of CARGO_KEYS) {
    const demanded = (demand ?? []).includes(key);
    const glutted = (glut ?? []).includes(key);
    if (!demanded && !glutted) continue;
    const label = locz(`Cargo.${key}.Name`);
    if (demanded) {
      rumors.push({
        key,
        label,
        kind: "demand",
        kindLabel: locz("Ports.IntelDemand")
      });
    }
    if (glutted) {
      rumors.push({
        key,
        label,
        kind: "glut",
        kindLabel: locz("Ports.IntelGlut")
      });
    }
  }
  return rumors;
}

function publicRumorLists(sec) {
  const rumorDemand = [...new Set([...(sec.revealedDemand ?? []), ...(sec.falseDemand ?? [])])];
  const rumorGlut = [...new Set([...(sec.revealedGlut ?? []), ...(sec.falseGlut ?? [])])].filter(
    (key) => !rumorDemand.includes(key)
  );
  return {
    rumorsOpen: rumorDemand.length > 0 || rumorGlut.length > 0,
    rumorDemand,
    rumorGlut
  };
}

function gmRumorChips(sec) {
  const chips = [];
  for (const key of CARGO_KEYS) {
    const label = locz(`Cargo.${key}.Name`);
    if ((sec.demand ?? []).includes(key)) {
      chips.push({
        key,
        label,
        kind: "demand",
        kindLabel: locz("Ports.IntelDemand"),
        fake: false,
        revealed: (sec.revealedDemand ?? []).includes(key)
      });
    }
    if ((sec.glut ?? []).includes(key)) {
      chips.push({
        key,
        label,
        kind: "glut",
        kindLabel: locz("Ports.IntelGlut"),
        fake: false,
        revealed: (sec.revealedGlut ?? []).includes(key)
      });
    }
    if ((sec.falseDemand ?? []).includes(key)) {
      chips.push({
        key,
        label,
        kind: "demand",
        kindLabel: locz("Ports.IntelDemand"),
        fake: true,
        revealed: true
      });
    }
    if ((sec.falseGlut ?? []).includes(key)) {
      chips.push({
        key,
        label,
        kind: "glut",
        kindLabel: locz("Ports.IntelGlut"),
        fake: true,
        revealed: true
      });
    }
  }
  return chips;
}

async function publishPortRumors(party, portId, secrets) {
  const crew = readCrew(party);
  if (!crew.settlements?.[portId]) return;
  const lists = publicRumorLists(secretPort(secrets, portId));
  await writeCrew(party, {
    settlements: {
      [portId]: lists
    }
  });
}

export class ShipManager extends HandlebarsApplicationMixin(ApplicationV2) {
  constructor(options = {}) {
    super(options);
    this.party = options.party ?? resolveParty();
    this.editingPort = null;
    this.openGazetteers = new Set();
    this.editingImpositionCatalog = false;
    this.catalogQuery = "";
    this.portQuery = "";
    this._secrets = null;
    this._pending = false;
  }

  static DEFAULT_OPTIONS = {
    id: "sns-ship-manager-{id}",
    classes: ["sns", "sns-ship-manager"],
    tag: "form",
    window: {
      icon: "fa-solid fa-skull-crossbones",
      title: "PCS.ShipManager.Title",
      resizable: true,
      contentClasses: ["sns-sheet-body"]
    },
    position: { width: 740, height: 720 },
    form: {
      handler: ShipManager.#onSubmit,
      submitOnChange: true,
      closeOnSubmit: false
    },
    actions: {
      adjustScore: ShipManager.#onAdjustScore,
      adjustPlunder: ShipManager.#onAdjustPlunder,
      rollInfamy: ShipManager.#onRollInfamy,
      rollSell: ShipManager.#onRollSell,
      sellDirect: ShipManager.#onSellDirect,
      buyImposition: ShipManager.#onBuyImposition,
      addImposition: ShipManager.#onAddImposition,
      editImposition: ShipManager.#onEditImposition,
      deleteImposition: ShipManager.#onDeleteImposition,
      exportImpositions: ShipManager.#onExportImpositions,
      importImpositions: ShipManager.#onImportImpositions,
      toggleImpositionCatalog: ShipManager.#onToggleImpositionCatalog,
      addImpositionGroup: ShipManager.#onAddImpositionGroup,
      editImpositionGroup: ShipManager.#onEditImpositionGroup,
      deleteImpositionGroup: ShipManager.#onDeleteImpositionGroup,
      rollShipSave: ShipManager.#onRollShipSave,
      rollShipSpellAttack: ShipManager.#onRollShipSpellAttack,
      addPort: ShipManager.#onAddPort,
      addCatalogPort: ShipManager.#onAddCatalogPort,
      deletePort: ShipManager.#onDeletePort,
      setCurrentPort: ShipManager.#onSetCurrentPort,
      toggleFavored: ShipManager.#onToggleFavored,
      toggleTag: ShipManager.#onToggleTag,
      payCrew: ShipManager.#onPayCrew,
      buyPlunder: ShipManager.#onBuyPlunder,
      buyDirect: ShipManager.#onBuyDirect,
      openGazetteer: ShipManager.#onOpenGazetteer,
      addPortNpc: ShipManager.#onAddPortNpc,
      deletePortNpc: ShipManager.#onDeletePortNpc,
      unlinkPortNpc: ShipManager.#onUnlinkPortNpc,
      togglePortNpcReveal: ShipManager.#onTogglePortNpcReveal,
      plunderHelp: ShipManager.#onPlunderHelp,
      sellOffer: ShipManager.#onSellOffer,
      clearOffer: ShipManager.#onClearOffer,
      buyOffer: ShipManager.#onBuyOffer,
      clearBuyOffer: ShipManager.#onClearBuyOffer,
      resetPortLimit: ShipManager.#onResetPortLimit,
      sacrifice: ShipManager.#onSacrifice,
      awardInfamy: ShipManager.#onAwardInfamy,
      awardPlunder: ShipManager.#onAwardPlunder,
      rollInjury: () => promptInjury(),
      clearLog: ShipManager.#onClearLog,
      deleteLogEntry: ShipManager.#onDeleteLogEntry,
      exportLog: ShipManager.#onExportLog,
      importLog: ShipManager.#onImportLog,
      addLogNote: ShipManager.#onAddLogNote,
      exportPorts: ShipManager.#onExportPorts,
      importPorts: ShipManager.#onImportPorts,
      hideCatalogPort: ShipManager.#onHideCatalogPort,
      hideCatalogRegion: ShipManager.#onHideCatalogRegion,
      renameRegion: ShipManager.#onRenameRegion,
      addCatalogRegion: ShipManager.#onAddCatalogRegion,
      removeCatalogRegion: ShipManager.#onRemoveCatalogRegion,
      restoreHiddenPorts: ShipManager.#onRestoreHiddenPorts,
      restoreHiddenRegions: ShipManager.#onRestoreHiddenRegions,
      pickPortJournal: ShipManager.#onPickPortJournal,
      openPortJournal: ShipManager.#onOpenPortJournal,
      editPort: ShipManager.#onEditPort,
      rollDaring: ShipManager.#onRollDaring,
      openActor: ShipManager.#onOpenActor
    }
  };

  static PARTS = {
    banner: { template: `${MODULE_PATH}/templates/ship-manager/banner.hbs` },
    tabs: { template: `${MODULE_PATH}/templates/ship-manager/tabs.hbs` },
    overview: { template: `${MODULE_PATH}/templates/ship-manager/overview.hbs`, scrollable: [""] },
    infamy: { template: `${MODULE_PATH}/templates/ship-manager/infamy.hbs`, scrollable: [""] },
    plunder: {
      template: `${MODULE_PATH}/templates/ship-manager/plunder.hbs`,
      scrollable: ["", ".sns-table-wrap"]
    },
    ports: { template: `${MODULE_PATH}/templates/ship-manager/ports.hbs`, scrollable: [""] },
    impositions: { template: `${MODULE_PATH}/templates/ship-manager/impositions.hbs`, scrollable: [""] },
    log: { template: `${MODULE_PATH}/templates/ship-manager/log.hbs`, scrollable: [".sns-log-panel"] }
  };

  static TABS = {
    primary: {
      tabs: [
        { id: "overview", icon: "fa-solid fa-compass" },
        { id: "infamy", icon: "fa-solid fa-skull" },
        { id: "plunder", icon: "fa-solid fa-sack-dollar" },
        { id: "ports", icon: "fa-solid fa-anchor" },
        { id: "impositions", icon: "fa-solid fa-hand-fist" },
        { id: "log", icon: "fa-solid fa-scroll" }
      ],
      initial: "overview",
      labelPrefix: "PCS.Tab"
    }
  };

  get title() {
    return this.party ? `${locz("ShipManager.Title")} — ${this.party.name}` : locz("ShipManager.Title");
  }

  /** Клик по подписи вкладки тоже должен переключать страницу. */
  _onClickTab(event) {
    const button = event.target.closest?.("[data-action='tab']");
    if (!button) return;
    const tab = button.dataset.tab;
    const group = button.dataset.group;
    if (!tab || !group || button.classList.contains("active") || event.button !== 0) return;
    this.changeTab(tab, group, { event, navElement: button.closest(".tabs") });
  }

  async _onFirstRender(context, options) {
    await super._onFirstRender?.(context, options);
    this.#placeClearOfSidebar();
    this.element.addEventListener("dragstart", (event) => {
      const portItem = event.target.closest?.(".sns-catalog-item[data-key]");
      if (portItem && this.element.contains(portItem)) {
        const payload = JSON.stringify({ sns: "catalog-port", key: portItem.dataset.key });
        event.dataTransfer.setData("text/sns-catalog", payload);
        event.dataTransfer.setData("text/plain", payload);
        event.dataTransfer.effectAllowed = "move";
        portItem.classList.add("is-dragging");
        event.stopPropagation();
        return;
      }
      const regionHandle = event.target.closest?.("[data-region-drag]");
      const regionBlock = regionHandle?.closest?.("[data-catalog-group]");
      if (regionBlock && this.element.contains(regionBlock)) {
        const payload = JSON.stringify({ sns: "catalog-region", id: regionBlock.dataset.region });
        event.dataTransfer.setData("text/sns-catalog", payload);
        event.dataTransfer.setData("text/plain", payload);
        event.dataTransfer.effectAllowed = "move";
        regionBlock.classList.add("is-dragging");
        event.stopPropagation();
      }
    });
    this.element.addEventListener("dragend", () => {
      this.element.querySelectorAll(".is-dragging, .drop-hover").forEach((el) => {
        el.classList.remove("is-dragging", "drop-hover");
      });
    });
    this.element.addEventListener("dragover", (event) => {
      const npcDrop = event.target.closest?.("[data-npc-drop]");
      if (npcDrop && this.element.contains(npcDrop) && game.user.isGM) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        npcDrop.classList.add("drop-hover");
        return;
      }
      const journalField = event.target.closest?.("[data-port-journal]");
      if (journalField) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        journalField.classList.add("drop-hover");
        return;
      }
      const catalogGroup = event.target.closest?.("[data-catalog-group]");
      if (catalogGroup && this.element.contains(catalogGroup)) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        catalogGroup.classList.add("drop-hover");
        return;
      }
      const zone = event.target.closest?.("[data-sns-roster]");
      if (!zone) return;
      event.preventDefault();
      zone.classList.add("drop-hover");
    });
    this.element.addEventListener("dragleave", (event) => {
      const npcDrop = event.target.closest?.("[data-npc-drop]");
      if (npcDrop && !npcDrop.contains(event.relatedTarget)) {
        npcDrop.classList.remove("drop-hover");
      }
      const journalField = event.target.closest?.("[data-port-journal]");
      if (journalField && !journalField.contains(event.relatedTarget)) {
        journalField.classList.remove("drop-hover");
      }
      const catalogGroup = event.target.closest?.("[data-catalog-group]");
      if (catalogGroup && !catalogGroup.contains(event.relatedTarget)) {
        catalogGroup.classList.remove("drop-hover");
      }
      const zone = event.target.closest?.("[data-sns-roster]");
      if (!zone) return;
      if (zone.contains(event.relatedTarget)) return;
      zone.classList.remove("drop-hover");
    });
    this.element.addEventListener("drop", (event) => {
      const npcDrop = event.target.closest?.("[data-npc-drop]");
      if (npcDrop && this.element.contains(npcDrop)) {
        event.preventDefault();
        npcDrop.classList.remove("drop-hover");
        this.#onDropPortNpc(event, npcDrop);
        return;
      }
      const journalField = event.target.closest?.("[data-port-journal]");
      if (journalField) {
        event.preventDefault();
        journalField.classList.remove("drop-hover");
        this.#onDropPortJournal(event, journalField);
        return;
      }
      const catalogGroup = event.target.closest?.("[data-catalog-group]");
      if (catalogGroup && this.element.contains(catalogGroup)) {
        event.preventDefault();
        catalogGroup.classList.remove("drop-hover");
        this.#onDropCatalog(event, catalogGroup);
        return;
      }
      const zone = event.target.closest?.("[data-sns-roster]");
      if (!zone) return;
      event.preventDefault();
      zone.classList.remove("drop-hover");
      this.#onDropRoster(event);
    });
    this.element.addEventListener("click", (event) => {
      const chip = event.target.closest?.("[data-sns-rumor]");
      if (!chip || !this.element.contains(chip) || !game.user.isGM) return;
      event.preventDefault();
      ShipManager.#onRumorClick.call(this, event, chip);
    });
    this.element.addEventListener("contextmenu", (event) => {
      const rumorZone = event.target.closest?.("[data-sns-rumors]");
      if (rumorZone && this.element.contains(rumorZone) && game.user.isGM) {
        event.preventDefault();
        event.stopPropagation();
        ShipManager.#onAddFalseRumor.call(this, rumorZone.dataset.portId);
        return;
      }
      const row = event.target.closest?.("[data-roster-id]");
      if (!row || !this.element.contains(row)) return;
      event.preventDefault();
      event.stopPropagation();
      ShipManager.#onRemoveRoster.call(this, event, row);
    });
  }

  async _onRender(context, options) {
    await super._onRender?.(context, options);
    this.#applySheetBackground();
    this.#bindPortFilters();
  }

  /** Блокирует кнопки окна, пока транзакция или бросок не завершены. */
  async #guard(target, task) {
    if (this._pending) return undefined;
    this._pending = true;
    const buttons = this.element
      ? [...this.element.querySelectorAll("button[data-action]")]
      : [];
    const wasDisabled = buttons.map((button) => button.disabled);
    for (const button of buttons) button.disabled = true;
    try {
      return await task();
    } finally {
      this._pending = false;
      buttons.forEach((button, index) => {
        if (button.isConnected) button.disabled = wasDisabled[index];
      });
    }
  }

  /** Ошибка формы: уведомить, перерисовать и заменить неверное значение. */
  async #rejectField(target, error) {
    if (error?.key) {
      notifyTransactionError(error);
    } else {
      ui.notifications.warn(locz("Warning.InvalidValue"));
    }
    target?.blur?.();
    await this.render(false);
  }

  /** Фокус после перерисовки не должен прокручивать вкладку наверх. */
  _syncPartState(partId, newElement, priorElement, state) {
    if (state.focus) {
      const next = newElement.querySelector(state.focus);
      next?.focus({ preventScroll: true });
      state.focus = undefined;
    }
    super._syncPartState(partId, newElement, priorElement, state);
  }

  #placeClearOfSidebar() {
    const width = Number(this.position.width) || 740;
    const height = Number(this.position.height) || 720;
    const sidebar = document.getElementById("sidebar");
    const rightUI = document.getElementById("ui-right");
    const host =
      sidebar && sidebar.getBoundingClientRect().width > 80 ? sidebar : rightUI;
    const box = host?.getBoundingClientRect();
    const margin = 16;
    const ceiling = box && box.width > 40 ? box.left : window.innerWidth;
    const nextWidth = Math.min(width, Math.max(520, ceiling - margin * 2));
    const maxLeft = ceiling - nextWidth - margin;
    const left = Math.max(margin, Math.min(96, maxLeft));
    const maxTop = Math.max(48, window.innerHeight - height - 56);
    const top = Math.max(48, Math.min(64, maxTop));
    this.setPosition({ left, top, width: nextWidth, height });
  }

  #resolveBackdropSrc() {
    const custom = String(setting(SETTINGS.sheetBackground) ?? "").trim();
    if (custom) return custom;
    const backdrop = String(readCrew(this.party).ship?.backdrop ?? "").trim();
    if (backdrop) return backdrop;
    return `${MODULE_PATH}/assets/ui/background.webp`;
  }

  #paintBackdrop(host, image) {
    if (!host) return;
    let layer = host.querySelector(":scope > .sns-sheet-backdrop");
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "sns-sheet-backdrop";
      layer.setAttribute("aria-hidden", "true");
      host.prepend(layer);
    }
    layer.style.backgroundImage = image;
    host.style.setProperty("--sns-sheet-bg", image);
  }

  #applySheetBackground() {
    const root = this.element;
    if (!root) return;
    const url = encodeURI(toSheetUrl(this.#resolveBackdropSrc()));
    const image = url ? `url("${url}")` : "none";
    const content = root.querySelector(".window-content") ?? root;
    root.querySelectorAll(".sns-sheet-backdrop").forEach((el) => {
      if (el.parentElement !== content) el.remove();
    });
    this.#paintBackdrop(content, image);
    const measure = () => {
      const banner = root.querySelector("[data-application-part='banner']");
      const tabs = root.querySelector("[data-application-part='tabs']");
      const offset = (banner?.offsetHeight ?? 0) + (tabs?.offsetHeight ?? 0);
      content.style.setProperty("--sns-texture-top", `${offset}px`);
    };
    measure();
    requestAnimationFrame(measure);
  }

  #bindPortFilters() {
    this.#bindSearchField(".sns-catalog-search", "catalogQuery", (value) => this.#filterCatalog(value));
    this.#bindSearchField(".sns-port-search", "portQuery", (value) => this.#filterImportedPorts(value));
  }

  #bindSearchField(selector, stateKey, apply) {
    const input = this.element.querySelector(selector);
    if (!input) return;
    const next = input.cloneNode(true);
    input.replaceWith(next);
    next.value = this[stateKey] ?? "";
    apply(next.value);
    next.addEventListener("input", (event) => {
      this[stateKey] = event.target.value;
      apply(event.target.value);
    });
    next.addEventListener("keydown", (event) => {
      if (event.key === "Enter") event.preventDefault();
    });
  }

  #filterCatalog(query) {
    const root = this.element.querySelector("[data-sns-catalog]");
    if (!root) return;
    const needle = String(query ?? "").trim().toLowerCase();
    let visible = 0;
    for (const block of root.querySelectorAll("[data-catalog-group]")) {
      let any = false;
      for (const btn of block.querySelectorAll("[data-action='addCatalogPort']")) {
        const hay = `${btn.dataset.search ?? ""} ${btn.textContent ?? ""}`.toLowerCase();
        const show = !needle || hay.includes(needle);
        const item = btn.closest(".sns-catalog-item");
        if (item) item.hidden = !show;
        else btn.hidden = !show;
        if (show) any = true;
      }
      block.hidden = needle ? !any : false;
      if (any) visible += 1;
    }
    const empty = root.querySelector("[data-catalog-empty]");
    if (empty) empty.hidden = visible > 0 || !needle;
  }

  #filterImportedPorts(query) {
    const root = this.element.querySelector("[data-sns-port-list]");
    if (!root) return;
    const needle = String(query ?? "").trim().toLowerCase();
    let visible = 0;
    for (const card of root.querySelectorAll("article.sns-port-chip")) {
      const hay = `${card.dataset.search ?? ""} ${card.textContent ?? ""}`.toLowerCase();
      const show = !needle || hay.includes(needle);
      card.hidden = !show;
      if (show) visible += 1;
    }
    const empty = root.querySelector("[data-port-search-empty]");
    if (empty) empty.hidden = visible > 0 || !needle;
  }

  /* ------------------------------------------------------------------ */

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const party = this.party;
    const crew = readCrew(party);
    const cap = infamyCap(party);
    const title = currentTitle(crew.infamy);
    const editable = canEditCrew(party);
    const isGM = game.user.isGM;
    const shipLvl = highestPartyLevel(party);

    this._secrets = readSecrets(party);

    return Object.assign(context, {
      party,
      crew,
      editable,
      isGM,
      tabs: this._prepareTabs("primary"),
      infamy: {
        value: crew.infamy,
        cap: Number.isFinite(cap) ? cap : "∞",
        track: infamyTrack(),
        trackTitle: impositionGroupName(impositionGroups().at(-1) ?? {}),
        capMultiplier: Math.max(0, Math.trunc(Number(setting(SETTINGS.infamyCapMultiplier)) || 0)),
        percent: Math.min(100, (crew.infamy / Math.max(1, infamyTrack())) * 100),
        title,
        titleLabel: currentTitleLabel(crew.infamy),
        atCap: Number.isFinite(cap) && crew.infamy >= cap,
        next: (() => {
          const t = impositionGroups().find((row) => crew.infamy < row.infamy);
          return t ? { infamy: t.infamy, name: impositionGroupName(t) } : null;
        })()
      },
      disrepute: crew.disrepute,
      averageLevel: averagePartyLevel(party),
      shipLevel: shipLvl,
      plunderTotal: totalPlunder(crew),
      usedHold: usedHold(crew),
      hold: Number(crew.ship?.hold) || 0,
      plunderValue: setting(SETTINGS.plunderValue),
      crewShare: setting(SETTINGS.crewShare),
      crewHeadcount: crewHeadcount(party, crew),
      treasury: formatTreasuryGold(partyTreasuryGold(party))
    });
  }

  async _preparePartContext(partId, context, options) {
    const ctx = await super._preparePartContext(partId, context, options);
    if (partId in (ctx.tabs ?? {})) ctx.tab = ctx.tabs[partId];

    const crew = ctx.crew;

    switch (partId) {
      case "overview":
        ctx.thresholds = impositionGroups().map((t) => ({
          key: t.key,
          infamy: t.infamy,
          name: impositionGroupName(t),
          benefit: impositionGroupBenefit(t),
          reached: crew.infamy >= t.infamy
        }));
        ctx.members = officerActors(this.party).map((m) => ({
          uuid: m.uuid,
          name: shortActorName(m.name),
          img: m.img,
          level: m.level,
          tip: `${locz("Field.LevelShort")} ${m.level}`
        }));
        ctx.roster = await ShipManager.#resolveRoster(crew, { editable: ctx.editable });
        ctx.cargo = this.#cargoRows(crew);
        break;

      case "infamy": {
        ctx.settlementCap = SETTLEMENT_CAP;
        ctx.favoredSlots = favoredPortSlots(crew.infamy);
        const secretDC = secretPort(this._secrets, crew.currentPort).infamyDC;
        ctx.defaultDC = secretDC ?? defaultInfamyDC(this.party);
        ctx.daringDC = defaultDaringDC(this.party);
        ctx.ports = this.#portRows(crew);
        ctx.canSacrifice = impositionSacrificeUnlocked(crew.infamy);
        ctx.showSacrifice = Boolean(impositionSacrificeGroup());
        ctx.sacrificeHint = (() => {
          const group = impositionSacrificeGroup();
          if (!group) return locz("Crew.SacrificeHint");
          return loc("Crew.SacrificeHint", { name: impositionGroupName(group), infamy: group.infamy });
        })();
        ctx.canDaring = ctx.editable && crew.infamy > crew.disrepute;
        break;
      }

      case "plunder": {
        const port = crew.settlements?.[crew.currentPort] ?? null;
        ctx.showMarket = ctx.isGM && Boolean(port);
        ctx.rumorsOpen = Boolean(port?.rumorsOpen);
        ctx.cargo = this.#cargoRows(crew, { withMarket: true });
        ctx.currentPort = port;
        const activeOffer =
          crew.offer?.settlementId &&
          crew.currentPort &&
          crew.offer.settlementId === crew.currentPort &&
          crew.settlements?.[crew.offer.settlementId]
            ? crew.offer
            : null;
        ctx.offer = activeOffer
          ? {
              ...activeOffer,
              categoryLabel: locz(`Cargo.${activeOffer.category}.Name`),
              count: Number(crew.plunder?.[activeOffer.category]) || 0
            }
          : null;
        const activeBuyOffer =
          crew.buyOffer?.settlementId &&
          crew.currentPort &&
          crew.buyOffer.settlementId === crew.currentPort &&
          crew.settlements?.[crew.buyOffer.settlementId]
            ? crew.buyOffer
            : null;
        ctx.buyOffer = activeBuyOffer
          ? {
              ...activeBuyOffer,
              categoryLabel: locz(`Cargo.${activeBuyOffer.category}.Name`)
            }
          : null;
        break;
      }

      case "ports":
        ctx.settlementCap = SETTLEMENT_CAP;
        ctx.ports = this.#portRows(crew, { full: true });
        ctx.sizes = SETTLEMENT_SIZE_KEYS.map((k) => ({ value: k, label: locz(`Settlement.${k}.Name`) }));
        ctx.profiles = MARKET_PROFILE_KEYS.map((k) => ({ value: k, label: locz(`Market.${k}.Name`) }));
        ctx.cargoKeys = CARGO_KEYS.map((k) => ({ value: k, label: locz(`Cargo.${k}.Name`) }));
        ctx.portQuery = this.portQuery ?? "";
        ctx.regions = catalogRegionOptions();
        {
          const config = readCatalogConfig();
          const used = Object.values(crew.settlements ?? {});
          const rows = ctx.isGM
            ? allCatalogPorts()
                .filter((entry) => !used.some((p) => p.catalogKey === entry.key))
                .filter((entry) => !config.hiddenRegions.includes(entry.region))
                .map((entry) => {
                  const size = locz(`Settlement.${entry.size}.Name`);
                  const profile = locz(`Market.${entry.profile}.Name`);
                  const regionLabelText = regionLabel(entry.region, config);
                  const camel = String(entry.key).replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
                  return {
                    key: entry.key,
                    name: entry.name,
                    size,
                    profile,
                    region: entry.region,
                    builtin: entry.builtin,
                    search: [entry.name, entry.key, camel, size, profile, entry.region, regionLabelText]
                      .filter(Boolean)
                      .join(" ")
                      .toLowerCase()
                  };
                })
            : [];
          ctx.catalog = rows;
          ctx.catalogQuery = this.catalogQuery ?? "";
          ctx.hiddenPortCount = config.hiddenPorts.length;
          ctx.hiddenRegionCount = config.hiddenRegions.length;
          const buckets = Object.fromEntries(config.regions.map((row) => [row.id, []]));
          for (const row of rows) {
            const id = buckets[row.region] ? row.region : "custom";
            (buckets[id] ?? (buckets.custom = [])).push(row);
          }
          ctx.catalogGroups = config.regions
            .filter((row) => !config.hiddenRegions.includes(row.id))
            .filter((row) => (buckets[row.id]?.length ?? 0) > 0 || !isCoreRegion(row.id))
            .map((row) => ({
              id: row.id,
              label: regionLabel(row.id, config),
              core: isCoreRegion(row.id),
              ports: buckets[row.id] ?? []
            }));
        }
        break;

      case "impositions": {
        const groups = {};
        const shipLvl = highestPartyLevel(this.party);
        const rank = infamyRank(crew.infamy);
        const prof = shipSpellProficiency(shipLvl);
        ctx.spellDC = shipSpellDC(shipLvl, crew.infamy);
        ctx.spellAttackBonus = signedMod(shipSpellAttackMod(shipLvl, crew.infamy));
        ctx.spellDCTip = loc("Infamy.SpellFormulaTip", {
          prof,
          level: shipLvl,
          rank,
          dc: ctx.spellDC
        });
        ctx.spellAttackTip = loc("Infamy.SpellAttackFormulaTip", {
          prof,
          level: shipLvl,
          rank,
          bonus: ctx.spellAttackBonus
        });
        ctx.spellSaves = [
          { slug: "fortitude", icon: "fa-heart-pulse" },
          { slug: "reflex", icon: "fa-person-running" },
          { slug: "will", icon: "fa-brain" }
        ].map((row) => ({
          ...row,
          label: game.i18n.localize(CONFIG.PF2E?.saves?.[row.slug] ?? row.slug)
        }));
        for (const imposition of allImpositions()) {
          const cost = impositionCost(imposition, crew.infamy);
          const name = impositionName(imposition);
          const rawText = impositionText(imposition);
          const textPlain = rawText.replace(
            /\{([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\}/g,
            (_, slug) => slug.replace(/-/g, " ")
          );
          (groups[imposition.tier] ??= []).push({
            key: imposition.key,
            icon: imposition.icon,
            name,
            textPlain,
            text: await enrichImpositionText(imposition),
            cost,
            discounted: cost < imposition.cost,
            baseCost: imposition.cost,
            unlocked: impositionUnlocked(imposition, crew.infamy),
            affordable: crew.disrepute >= cost
          });
        }
        ctx.editingImpositionCatalog = Boolean(ctx.isGM && this.editingImpositionCatalog);
        ctx.groups = impositionGroups()
          .map((t) => ({
            key: t.key,
            name: impositionGroupName(t),
            required: t.infamy,
            unlocked: t.infamy === 0 || crew.infamy >= t.infamy,
            open: t.infamy === 0,
            halves: t.halves,
            halvesName: t.halves
              ? impositionGroupName(impositionGroups().find((row) => row.key === t.halves) ?? { key: t.halves })
              : "",
            saleBonus: Number(t.saleBonus) || 0,
            buyBonus: Number(t.buyBonus) || 0,
            saleBonusLabel: signedBonus(t.saleBonus),
            buyBonusLabel: signedBonus(t.buyBonus),
            sacrifice: t.sacrifice === true,
            favoredSlots: Number(t.favoredSlots) || 0,
            favoredBonus: Number(t.favoredBonus) || 0,
            favoredBonusLabel: signedBonus(t.favoredBonus),
            items: groups[t.key] ?? []
          }))
          .filter((g) => {
            if (ctx.editingImpositionCatalog) return true;
            if (g.open) return ctx.isGM || g.items.length;
            if (!g.items.length) return false;
            return g.unlocked || ctx.isGM;
          });
        break;
      }

      case "log":
        // Не называть поля when/type/text/user: часть модулей регистрирует
        // одноимённые Handlebars-хелперы (when с operator) и ломает рендер.
        ctx.canNote = canUserViewParty(this.party, game.user);
        ctx.entries = (Array.isArray(crew.log) ? crew.log : [])
          .filter((e) => e && typeof e === "object")
          .map((e) => {
            return {
              entryId: String(e.id ?? ""),
              entryType: String(e.type ?? "event"),
              entryText: String(e.text ?? "").replace(/\s*\(\d+%\)/g, ""),
              who: String(e.user ?? ""),
              stamp: formatLogStamp(e)
            };
          });
        break;
    }

    return ctx;
  }

  static async #resolveRoster(crew, { editable = false } = {}) {
    const rows = [];
    for (const entry of crew.roster ?? []) {
      if (!entry?.uuid) continue;
      const actor = await fromUuid(entry.uuid).catch(() => null);
      if (!actor) {
        const bits = [locz("Roster.Missing")];
        if (editable) bits.push(locz("Roster.RemoveHint"));
        rows.push({
          id: entry.id,
          uuid: entry.uuid,
          name: shortActorName(entry.name) || locz("Roster.Missing"),
          img: entry.img || "icons/svg/mystery-man.svg",
          missing: true,
          tip: bits.join(" · ")
        });
        continue;
      }
      const level = actor.level ?? actor.system?.details?.level?.value ?? null;
      const typeLabel = actorTypeLabel(actor);
      const bits = [typeLabel, level != null ? `${locz("Field.LevelShort")} ${level}` : null];
      if (editable) bits.push(locz("Roster.RemoveHint"));
      rows.push({
        id: entry.id,
        uuid: actor.uuid,
        name: shortActorName(actor.name),
        img: actor.img,
        typeLabel,
        level,
        tip: bits.filter(Boolean).join(" · ")
      });
    }
    return rows;
  }

  #cargoRows(crew, { withMarket = false } = {}) {
    const port = crew.settlements?.[crew.currentPort] ?? null;
    const isGM = game.user.isGM;
    const sec = isGM && port ? secretPort(this._secrets, port.id) : null;
    const offer = crew.offer;
    const rumorsOpen = Boolean(port?.rumorsOpen);
    return CARGO_KEYS.map((key) => {
      const rumorDemanded = rumorsOpen && (port.rumorDemand ?? []).includes(key);
      const rumorGlutted = rumorsOpen && (port.rumorGlut ?? []).includes(key);
      const row = {
        key,
        name: locz(`Cargo.${key}.Name`),
        hint: locz(`Cargo.${key}.Hint`),
        icon: CARGO_CATEGORIES[key].icon,
        illegal: CARGO_CATEGORIES[key].illegal,
        bulk: CARGO_CATEGORIES[key].bulk,
        count: Number(crew.plunder?.[key]) || 0,
        canRepeat: Boolean(
          offer &&
            offer.category === key &&
            offer.settlementId === crew.currentPort &&
            crew.currentPort
        ),
        demanded: isGM ? false : rumorDemanded,
        glutted: isGM ? false : rumorGlutted
      };
      if (withMarket && port && isGM && sec) {
        const terms = termsFor(this.party, crew, crew.currentPort, key, {
          secrets: this._secrets,
          level: averagePartyLevel(this.party)
        });
        if (terms) {
          const demanded = (sec.demand ?? []).includes(key);
          const glutted = (sec.glut ?? []).includes(key);
          Object.assign(row, {
            base: terms.base,
            max: terms.max,
            buyPercent: terms.buyPercent,
            dc: terms.dc,
            demanded,
            glutted,
            rumorMismatch:
              rumorsOpen && (rumorDemanded !== demanded || rumorGlutted !== glutted)
          });
        }
      }
      return row;
    });
  }

  #portRows(crew, { full = false } = {}) {
    const slots = favoredPortSlots(crew.infamy);
    const isGM = game.user.isGM;
    return Object.values(crew.settlements ?? {})
      .sort((a, b) => {
        const rank = (port) => {
          if (crew.currentPort === port.id) return 0;
          const favored = crew.favoredPorts.indexOf(port.id);
          if (favored >= 0 && favored < slots) return 1;
          return 2;
        };
        const diff = rank(a) - rank(b);
        if (diff) return diff;
        if (rank(a) === 1) {
          return crew.favoredPorts.indexOf(a.id) - crew.favoredPorts.indexOf(b.id);
        }
        return String(a.name ?? "").localeCompare(String(b.name ?? ""), game.i18n.lang || "ru");
      })
      .map((port) => {
        const favoredIndex = crew.favoredPorts.indexOf(port.id);
        const sizeCircum = infamySizeCircumstance(port.size, port.profile);
        const sec = isGM ? secretPort(this._secrets, port.id) : null;
        const rumorsOpen = Boolean(port.rumorsOpen);
        const rumors = isGM ? gmRumorChips(sec ?? {}) : rumorsOpen ? rumorTags(port.rumorDemand, port.rumorGlut) : [];
        const playerRumors = rumorsOpen ? rumorTags(port.rumorDemand, port.rumorGlut) : [];
        const marketCount = isGM ? rumorTags(sec?.demand, sec?.glut).length : rumors.length;
        const catalog = catalogPort(port.catalogKey);
        const saleSize = saleSizeKey({
          size: port.size,
          marketSize: port.marketSize || catalog?.marketSize
        });
        const journal = (() => {
          if (!port.journalUuid) return null;
          try {
            return fromUuidSync(port.journalUuid);
          } catch {
            return null;
          }
        })();
        const searchParts = [
          port.name,
          port.size,
          port.profile,
          port.playerNotes,
          port.journalUuid,
          locz(`Settlement.${port.size}.Name`),
          port.profile ? locz(`Market.${port.profile}.Name`) : "",
          port.level,
          port.traits,
          port.blurb,
          port.government,
          port.population,
          port.languages,
          port.religions,
          port.threats,
          port.other,
          port.npcs
        ];
        const row = {
          ...port,
          ...Object.fromEntries(
            PORT_GAZETTEER_FIELDS.map((field) => [field, gazetteerValue(port, catalog, field)])
          ),
          playerNotes: String(port.playerNotes ?? ""),
          journalUuid: String(port.journalUuid ?? ""),
          journalName: journal?.name ?? "",
          hasJournal: Boolean(journal),
          region: port.region || catalog?.region || "",
          sizeLabel: locz(`Settlement.${port.size}.Name`),
          profileLabel: port.profile ? locz(`Market.${port.profile}.Name`) : "",
          profileIcon: MARKET_PROFILES[port.profile]?.icon ?? "fa-anchor",
          current: crew.currentPort === port.id,
          favored: favoredIndex >= 0 && favoredIndex < slots,
          favoredIndex,
          remaining: Math.max(0, SETTLEMENT_CAP - (Number(port.gained) || 0)),
          baseSale: SETTLEMENT_SIZES[saleSize]?.base ?? 0,
          rumorCount: marketCount,
          rumors,
          playerRumors,
          rumorsOpen,
          notes: isGM ? sec?.notes ?? "" : "",
          infamyDC: isGM ? sec?.infamyDC ?? "" : "",
          editing: isGM && this.editingPort === port.id,
          sizeCircum,
          level: gazetteerValue(port, catalog, "level"),
          traitChips: settlementTraitChips(gazetteerValue(port, catalog, "traits")),
          blurb: isGM ? gazetteerValue(port, catalog, "blurb") : "",
          other: isGM ? gazetteerValue(port, catalog, "other") : "",
          gazetteer: gazetteerRows(port, catalog),
          gazetteerOpen: this.openGazetteers.has(port.id),
          npcs: parsePortNpcs(gazetteerValue(port, catalog, "npcs")).map((npc) => {
            const uuid = String(port.npcLinks?.[npc.key] ?? "").trim();
            let actor = null;
            if (uuid) {
              try {
                actor = fromUuidSync(uuid);
              } catch {
                actor = null;
              }
            }
            return {
              ...npc,
              uuid,
              actorName: actor?.name ?? "",
              linked: Boolean(actor),
              revealed: port.npcRevealed?.[npc.key] === true
            };
          }),
          search: searchParts
            .filter(Boolean)
            .join(" ")
            .toLowerCase()
        };
        row.shownNpcs = isGM ? row.npcs : row.npcs.filter((npc) => npc.revealed);
        row.canExpand = Boolean(
          row.traitChips.length || row.blurb || row.other || row.gazetteer.length || row.shownNpcs.length
        );
        if (full && isGM && sec) {
          row.cargo = CARGO_KEYS.map((key) => ({
            key,
            label: locz(`Cargo.${key}.Name`),
            demanded: (sec.demand ?? []).includes(key),
            glutted: (sec.glut ?? []).includes(key)
          }));
        }
        return row;
      });
  }

  /* ---------------------------- Обработчики --------------------------- */

  static async #onSubmit(event, form, formData) {
    const field = event?.target?.name;
    if (!field) return;
    if (field === "logNote") {
      // submitOnChange срабатывает при уходе с поля; запись добавляется
      // кнопкой «Записать» или Enter, иначе получится дубль.
      if (event?.type === "change") return;
      return ShipManager.#onAddLogNote.call(this, event);
    }
    if (!canEditCrew(this.party)) {
      ui.notifications.warn(locz("Warning.NoPermission"));
      await this.render(false);
      return;
    }

    const raw = foundry.utils.expandObject(formData.object);
    const crew = readCrew(this.party);
    const target = event?.target ?? null;
    const fail = (error) => this.#rejectField(target, error);
    const apply = async (action, payload) => {
      const result = await transact(action, { partyId: this.party.id, ...payload });
      if (!result.ok) {
        await fail(result.error);
        return null;
      }
      await this.render(false);
      return result;
    };

    if (field === "infamy" || field === "disrepute") {
      const value = Number(raw[field]);
      if (!Number.isFinite(value)) return fail({ key: "Warning.InvalidValue", data: { field } });
      return apply("setScore", { score: field, value });
    }

    if (field === "crewDebt" || field === "morale" || field === "hands" || field === "saleDCMod") {
      if (!game.user.isGM) return fail({ key: "Warning.GMOnly" });
      const value = Number(raw[field]);
      if (!Number.isFinite(value)) return fail({ key: "Warning.InvalidValue", data: { field } });
      return apply("setScore", { score: field, value });
    }

    if (field.startsWith("ship.")) {
      const prop = field.slice("ship.".length);
      if (prop === "hold") {
        const hold = Number(raw.ship?.hold);
        if (!Number.isFinite(hold) || hold < 0) {
          return fail({ key: "Warning.InvalidValue", data: { field } });
        }
        return apply("setShip", { hold });
      }
      if (prop === "name" || prop === "notes") {
        return apply("setShip", { [prop]: raw.ship?.[prop] });
      }
      return;
    }

    if (field.startsWith("plunder.")) {
      const category = field.split(".")[1];
      const count = Number(raw.plunder?.[category]);
      if (!CARGO_KEYS.includes(category) || !Number.isFinite(count) || count < 0) {
        return fail({ key: "Warning.InvalidValue", data: { field } });
      }
      return apply("setCargoCount", { category, count });
    }

    if (field.startsWith("settlements.")) {
      const [, id, ...rest] = field.split(".");
      const prop = rest.join(".");
      const port = crew.settlements?.[id];
      if (!port || !prop) return;

      if (prop === "playerNotes") {
        return apply("setPlayerNotes", {
          portId: id,
          notes: String(raw.settlements?.[id]?.playerNotes ?? "")
        });
      }

      if (!game.user.isGM) return fail({ key: "Warning.GMOnly" });

      const incoming = raw.settlements?.[id] ?? {};

      if (prop === "notes") {
        await updatePortSecrets(this.party, id, { notes: String(incoming.notes ?? "") });
        await this.render(false);
        return;
      }

      if (prop === "infamyDC") {
        const rawDC = incoming.infamyDC;
        const value = rawDC === "" || rawDC == null ? 0 : Number(rawDC);
        if (!Number.isFinite(value) || value < 0) {
          return fail({ key: "Warning.InvalidValue", data: { field } });
        }
        await updatePortSecrets(this.party, id, {
          infamyDC: value > 0 ? Math.trunc(value) : null
        });
        await this.render(false);
        return;
      }

      const publicPatch = {};
      if (prop === "name") {
        const name = String(incoming.name ?? "").trim().slice(0, 120);
        if (!name) return fail({ key: "Warning.InvalidValue", data: { field } });
        publicPatch.name = name;
      } else if (prop === "size" || prop === "profile") {
        const keys = prop === "size" ? SETTLEMENT_SIZE_KEYS : MARKET_PROFILE_KEYS;
        if (!keys.includes(incoming[prop])) {
          return fail({ key: "Warning.InvalidValue", data: { field } });
        }
        publicPatch[prop] = incoming[prop];
      } else if (prop === "region") {
        publicPatch.region = String(incoming.region ?? "").trim().slice(0, 80);
      } else if (prop === "journalUuid") {
        publicPatch.journalUuid = String(incoming.journalUuid ?? "").trim().slice(0, 200);
      } else if (prop === "gained") {
        const gained = Number(incoming.gained);
        if (!Number.isFinite(gained) || gained < 0) {
          return fail({ key: "Warning.InvalidValue", data: { field } });
        }
        publicPatch.gained = Math.clamp(Math.trunc(gained), 0, SETTLEMENT_CAP);
      } else if (prop === "locked") {
        const box = form?.querySelector(`input[type="checkbox"][name="settlements.${id}.locked"]`);
        publicPatch.locked =
          target?.type === "checkbox" ? target.checked : (box?.checked ?? false);
      } else if (prop === "level") {
        const rawLevel = incoming.level;
        publicPatch.level =
          rawLevel === "" || rawLevel == null ? "" : String(Math.clamp(Math.trunc(Number(rawLevel) || 0), 0, 30));
      } else if (
        ["traits", "blurb", "government", "population", "languages", "religions", "threats", "other", "npcs"].includes(
          prop
        )
      ) {
        publicPatch[prop] = String(incoming[prop] ?? "").trim();
      } else if (prop.startsWith("npc.")) {
        const [, key, field] = prop.split(".");
        if (!key || (field !== "name" && field !== "detail")) return;
        return this.#guard(target, async () => {
          const entries = this.#portNpcEntries(port);
          const entry = entries.find((npc) => npc.key === key);
          if (!entry) return;
          entry[field] = String(incoming.npc?.[key]?.[field] ?? "").trim();
          await this.#writePortNpcs(id, entries);
          await this.render(false);
        });
      } else {
        return;
      }

      try {
        await writeCrew(this.party, { settlements: { [id]: publicPatch } });
        if (prop === "region" && port.catalogKey && publicPatch.region) {
          await setPortRegion(port.catalogKey, publicPatch.region);
        }
        await this.render(false);
      } catch (error) {
        console.error(`${MODULE_ID} | не удалось сохранить порт`, error);
        await fail({ key: "Warning.InvalidValue", data: { field } });
      }
    }
  }

  static async #onAwardInfamy(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      try {
        await promptAwardInfamy(this.party);
      } catch (error) {
        console.error(`${MODULE_ID} | award infamy`, error);
        ui.notifications.error(error.message);
      }
      await this.render(false);
    });
  }

  static async #onAwardPlunder(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      try {
        await promptAwardPlunder(this.party);
      } catch (error) {
        console.error(`${MODULE_ID} | award plunder`, error);
        ui.notifications.error(error.message);
      }
      await this.render(false);
    });
  }

  static async #onAdjustScore(event, target) {
    event?.preventDefault?.();
    return this.#guard(target, async () => {
      const { score, delta } = target.dataset;
      const result = await transact("adjustScore", {
        partyId: this.party.id,
        score,
        delta: Number(delta) || 0
      });
      if (!result.ok) return;
      if (result.atCap) {
        ui.notifications.info(
          loc("Infamy.AtCap", {
            cap: result.cap,
            level: result.level,
            track: result.track
          })
        );
      }
      await this.render(false);
    });
  }

  static async #onAdjustPlunder(event, target) {
    event?.preventDefault?.();
    return this.#guard(target, async () => {
      const { category, delta } = target.dataset;
      const result = await transact("adjustPlunder", {
        partyId: this.party.id,
        category,
        delta: Number(delta) || 0
      });
      if (result.ok) await this.render(false);
    });
  }

  static async #onRollInfamy(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const crew = readCrew(this.party);
      const members = officerActors(this.party);
      if (!members.length) return ui.notifications.warn(locz("Warning.NoMembers"));
      if (!crew.currentPort || !crew.settlements?.[crew.currentPort]) {
        return ui.notifications.warn(locz("Infamy.NeedPort"));
      }

      if (!membersHaveSkills(members)) return ui.notifications.warn(locz("Warning.NoMembers"));

      const port = crew.settlements[crew.currentPort];
      const stock = { ...crew.plunder };
      const plunderRows = CARGO_KEYS.filter((k) => (stock[k] ?? 0) > 0)
        .map(
          (k) => `<div class="form-group">
          <label>${locz(`Cargo.${k}.Name`)} <span class="hint">(${stock[k]})</span></label>
          <input type="number" name="plunder.${k}" value="0" min="0" max="${stock[k]}" step="1" data-dtype="Number" />
        </div>`
        )
        .join("");

      const secretDC = secretPort(this._secrets, crew.currentPort).infamyDC;
      const defaultDC = secretDC ?? defaultInfamyDC(this.party);
      const content = `
      <p class="hint">${locz("Infamy.RollHint")}</p>
      <p><strong>${locz("Field.Port")}:</strong> ${foundry.utils.escapeHTML(port.name)}</p>
      ${actorSkillPickerHTML(members)}
      ${modifierPreviewHTML(infamyModifierRows(crew, crew.currentPort, 0))}
      ${game.user.isGM ? `<div class="form-group"><label>${locz("Field.DC")}</label><input type="number" name="dc" value="${defaultDC}" data-dtype="Number" /></div>` : ""}
      ${plunderRows ? `<fieldset><legend>${locz("Infamy.SpendPlunder")}</legend><p class="hint">${locz("Infamy.SpendPlunderHint")}</p>${plunderRows}</fieldset>` : `<p class="hint">${locz("Infamy.NeedProof")}</p>`}`;

      const result = await foundry.applications.api.DialogV2.input({
        classes: ["sns-dialog"],
        window: { title: locz("Infamy.Activity"), icon: "fa-solid fa-skull" },
        position: { width: 480 },
        content,
        render: (_event, dialog) => {
          bindActorSkillPicker(dialog, members, infamyStatistics);
          const root = dialog.element;
          const refresh = () => {
            let spent = 0;
            for (const input of root.querySelectorAll("input[name^='plunder.']")) {
              spent += Math.max(0, Math.trunc(Number(input.value) || 0));
            }
            const box = root.querySelector(".sns-mod-preview");
            if (!box) return;
            box.outerHTML = modifierPreviewHTML(infamyModifierRows(crew, crew.currentPort, spent));
          };
          root.addEventListener("input", (event) => {
            if (String(event.target?.name ?? "").startsWith("plunder.")) refresh();
          });
        },
        ok: { label: locz("Field.Roll"), icon: "fa-solid fa-dice-d20" }
      });
      if (!result) return;

      const actor = game.actors.get(result.actorId);
      const skill = String(result.skill ?? "");
      if (!actor) return ui.notifications.warn(locz("Warning.NoMembers"));

      // Диалог не должен позволить потратить больше, чем лежит в трюме.
      const spend = {};
      for (const key of CARGO_KEYS) {
        const requested = Math.trunc(Number(result.plunder?.[key]) || 0);
        if (requested > 0) spend[key] = Math.min(requested, Number(stock[key]) || 0);
      }

      await influenceInfamy({
        party: this.party,
        actor,
        skill,
        settlementId: crew.currentPort,
        dc: game.user.isGM && result.dc ? Number(result.dc) : null,
        plunderSpent: spend
      });
      await this.render(false);
    });
  }

  static async #onRollSell(event, target) {
    event?.preventDefault?.();
    return this.#guard(target, async () => {
      const crew = readCrew(this.party);
      const members = officerActors(this.party);
      if (!members.length) return ui.notifications.warn(locz("Warning.NoMembers"));

      const preselect = target?.dataset.category ?? null;
      const available = CARGO_KEYS.filter((k) => (crew.plunder[k] ?? 0) > 0);
      if (!available.length) return ui.notifications.warn(locz("Plunder.Empty"));
      if (!crew.currentPort || !crew.settlements?.[crew.currentPort]) {
        return ui.notifications.warn(locz("Plunder.PickPort"));
      }

      if (!membersHaveSkills(members)) return ui.notifications.warn(locz("Plunder.NoSkill"));

      const port = crew.settlements[crew.currentPort];
      const content = `
      <p class="hint">${locz("Plunder.RollHint")}</p>
      <p><strong>${locz("Field.Port")}:</strong> ${port.name}</p>
      ${actorSkillPickerHTML(members)}
      <div class="form-group"><label>${locz("Field.Cargo")}</label>
        ${selectHTML("category", available.map((k) => ({ value: k, label: `${locz(`Cargo.${k}.Name`)} (${crew.plunder[k]})`, selected: k === preselect })))}</div>`;

      const result = await foundry.applications.api.DialogV2.input({
        classes: ["sns-dialog"],
        window: { title: locz("Plunder.Activity"), icon: "fa-solid fa-sack-dollar" },
        position: { width: 480 },
        content,
        render: (_event, dialog) => bindActorSkillPicker(dialog, members, plunderStatistics),
        ok: { label: locz("Field.Roll"), icon: "fa-solid fa-dice-d20" }
      });
      if (!result) return;

      const actor = game.actors.get(result.actorId);
      const skill = String(result.skill ?? "");
      if (!actor) return ui.notifications.warn(locz("Warning.NoMembers"));

      await sellPlunder({
        party: this.party,
        actor,
        category: result.category,
        settlementId: crew.currentPort,
        skill
      });
      await this.render(false);
    });
  }

  static async #onSellDirect(event, target) {
    event?.preventDefault?.();
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    return this.#guard(target, async () => {
      const crew = readCrew(this.party);
      const preselect = target?.dataset.category ?? null;
      const available = CARGO_KEYS.filter((k) => (crew.plunder[k] ?? 0) > 0);
      if (!available.length) return ui.notifications.warn(locz("Plunder.Empty"));
      if (!crew.currentPort || !crew.settlements?.[crew.currentPort]) {
        return ui.notifications.warn(locz("Plunder.PickPort"));
      }

      const port = crew.settlements[crew.currentPort];
      const level = averagePartyLevel(this.party);
      const averages = {};
      const chosen = available.includes(preselect) ? preselect : available[0];
      const options = available.map((k) => {
        const sale = averageSaleGold(this.party, crew, crew.currentPort, k, {
          secrets: this._secrets,
          level
        });
        averages[k] = sale?.gold ?? 0;
        return {
          value: k,
          label: `${locz(`Cargo.${k}.Name`)} (${crew.plunder[k]}) — ${averages[k]} ${locz("Field.GP")}`,
          selected: k === chosen
        };
      });
      const start = chosen;

      const result = await foundry.applications.api.DialogV2.input({
        classes: ["sns-dialog"],
        window: { title: locz("Plunder.DirectSell"), icon: "fa-solid fa-coins" },
        position: { width: 480 },
        content: `
        <p class="hint">${locz("Plunder.DirectSellHint")}</p>
        <p><strong>${locz("Field.Port")}:</strong> ${port.name}</p>
        <div class="form-group"><label>${locz("Field.Cargo")}</label>
          ${selectHTML("category", options)}</div>
        <div class="form-group"><label>${locz("Field.Count")}</label>
          <input type="number" name="count" value="1" min="1" step="1" data-dtype="Number" /></div>
        <div class="form-group"><label>${locz("Plunder.DirectSellGold")}</label>
          <input type="number" name="gold" value="${averages[start] ?? 0}" min="0" step="1" data-dtype="Number" /></div>`,
        ok: { label: locz("Plunder.DirectSell"), icon: "fa-solid fa-coins" },
        render: (_event, dialog) => {
          const root = dialog.element;
          const category = root?.querySelector("[name=category]");
          const gold = root?.querySelector("[name=gold]");
          if (!category || !gold) return;
          let touched = false;
          gold.addEventListener("input", () => {
            touched = true;
          });
          category.addEventListener("change", () => {
            if (touched) return;
            gold.value = String(averages[category.value] ?? 0);
          });
        }
      });
      if (!result) return;

      const count = Math.max(1, Math.trunc(Number(result.count) || 0));
      const fallback = averages[result.category] ?? 0;
      const gold =
        result.gold === "" || result.gold == null
          ? fallback
          : Math.max(0, Math.round(Number(result.gold) || 0));
      const sold = await sellDirect(this.party, {
        category: result.category,
        count,
        gold
      });
      if (sold) await this.render(false);
    });
  }

  static async #onRollShipSave(event, target) {
    event?.preventDefault?.();
    return this.#guard(target, async () => {
      await rollShipSpellSave(this.party, target.dataset.save);
    });
  }

  static async #onRollShipSpellAttack(event, target) {
    event?.preventDefault?.();
    return this.#guard(target, async () => {
      await rollShipSpellAttack(this.party, event);
    });
  }

  static async #onBuyImposition(event, target) {
    event?.preventDefault?.();
    return this.#guard(target, async () => {
      const bought = await buyImposition(this.party, target.dataset.key);
      if (bought) await this.render(false);
    });
  }

  static async #promptImposition(existing = null) {
    const groups = impositionGroups();
    const selectedTier = existing?.tier ?? groups[0]?.key;
    const tiers = groups.map((t) => ({
      value: t.key,
      label: impositionGroupName(t),
      selected: selectedTier === t.key
    }));
    const iconList = [...IMPOSITION_ICONS];
    if (existing?.icon && !iconList.includes(existing.icon)) iconList.unshift(existing.icon);
    const icons = iconList.map((icon) => ({
      value: icon,
      label: game.i18n.has(`PCS.Imposition.IconLabels.${icon}`)
        ? locz(`Imposition.IconLabels.${icon}`)
        : icon.replace(/^fa-/, ""),
      selected: (existing?.icon ?? "fa-anchor") === icon
    }));
    const result = await foundry.applications.api.DialogV2.input({
      classes: ["sns-dialog"],
      window: {
        title: existing?.key ? locz("Imposition.Edit") : locz("Imposition.Add"),
        icon: "fa-solid fa-scroll"
      },
      position: { width: 520 },
      content: `
        <div class="form-group">
          <label>${locz("Field.Name")}</label>
          <input type="text" name="name" value="${foundry.utils.escapeHTML(existing?.name ?? "")}" />
        </div>
        <div class="form-group">
          <label>${locz("Imposition.Text")}</label>
          <textarea name="text" rows="4">${foundry.utils.escapeHTML(existing?.text ?? "")}</textarea>
          <p class="hint">${locz("Imposition.TextHint")}</p>
        </div>
        <div class="form-group">
          <label>${locz("Imposition.Tier")}</label>
          ${selectHTML("tier", tiers)}
        </div>
        <div class="form-group">
          <label>${locz("Imposition.Cost")}</label>
          <input type="number" name="cost" value="${existing?.cost ?? 5}" min="0" step="1" />
        </div>
        <div class="form-group">
          <label>${locz("Imposition.Icon")}</label>
          ${selectHTML("icon", icons)}
        </div>`,
      ok: { label: locz("Ports.Done"), icon: "fa-solid fa-check" }
    });
    if (!result) return null;
    return {
      key: existing?.key,
      name: result.name,
      text: result.text,
      tier: result.tier,
      cost: result.cost,
      icon: result.icon
    };
  }

  static async #onAddImposition(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const data = await ShipManager.#promptImposition(
      target?.dataset?.tier ? { tier: target.dataset.tier } : null
    );
    if (!data) return;
    await saveImposition(data);
    this.render();
  }

  static async #onEditImposition(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const key = target.dataset.key;
    const current = allImpositions().find((row) => row.key === key);
    if (!current) return;
    const data = await ShipManager.#promptImposition({
      ...current,
      name: impositionName(current),
      text: impositionText(current)
    });
    if (!data) return;
    await saveImposition({ ...current, ...data, key });
    this.render();
  }

  static async #onExportImpositions() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    downloadImpositions("sns-impositions.json");
  }

  static async #onImportImpositions() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    try {
      const payload = await importImpositionFile();
      if (!payload) return;
      const count = payload.impositions?.length ?? 0;
      if (!count) return ui.notifications.warn(locz("Imposition.ImportEmpty"));
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: locz("Imposition.Import"), icon: "fa-solid fa-file-import" },
        content: `<p>${loc("Imposition.ImportConfirm", { count })}</p>`
      });
      if (!confirmed) return;
      await importImpositionPayload(payload);
      ui.notifications.info(loc("Imposition.Imported", { count }));
      this.render();
    } catch (error) {
      console.error(`${MODULE_ID} | import impositions`, error);
      ui.notifications.error(error.message);
    }
  }

  static async #onToggleImpositionCatalog() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    this.editingImpositionCatalog = !this.editingImpositionCatalog;
    this.render();
  }

  static async #promptImpositionGroup(existing = null) {
    const others = impositionGroups().filter((row) => row.key !== existing?.key);
    const halves = [
      { value: "", label: locz("Imposition.GroupHalvesNone"), selected: !existing?.halves },
      ...others.map((row) => ({
        value: row.key,
        label: impositionGroupName(row),
        selected: existing?.halves === row.key
      }))
    ];
    const result = await foundry.applications.api.DialogV2.input({
      classes: ["dialog", "sns-dialog"],
      window: {
        title: existing ? locz("Imposition.EditGroup") : locz("Imposition.AddGroup"),
        icon: "fa-solid fa-folder"
      },
      position: { width: 460 },
      content: `
        <div class="form-group">
          <label>${locz("Imposition.GroupName")}</label>
          <input type="text" name="name" value="${foundry.utils.escapeHTML(existing ? impositionGroupName(existing) : "")}" />
        </div>
        <div class="form-group">
          <label>${locz("Imposition.GroupInfamy")}</label>
          <input type="number" name="infamy" value="${existing?.infamy ?? 0}" min="0" step="1" />
          <p class="hint">${locz("Imposition.GroupInfamyHint")}</p>
        </div>
        <div class="form-group">
          <label>${locz("Imposition.GroupHalves")}</label>
          ${selectHTML("halves", halves)}
          <p class="hint">${locz("Imposition.GroupHalvesHint")}</p>
        </div>
        <div class="form-group">
          <label>${locz("Imposition.GroupSaleBonus")}</label>
          <input type="number" name="saleBonus" value="${Number(existing?.saleBonus) || 0}" min="-10" max="10" step="1" data-dtype="Number" />
          <p class="hint">${locz("Imposition.GroupSaleBonusHint")}</p>
        </div>
        <div class="form-group">
          <label>${locz("Imposition.GroupBuyBonus")}</label>
          <input type="number" name="buyBonus" value="${Number(existing?.buyBonus) || 0}" min="-10" max="10" step="1" data-dtype="Number" />
          <p class="hint">${locz("Imposition.GroupBuyBonusHint")}</p>
        </div>
        <div class="form-group">
          <label class="sns-checkbox">${locz("Imposition.GroupSacrifice")}
            <input type="checkbox" name="sacrifice" ${existing?.sacrifice ? "checked" : ""} />
          </label>
          <p class="hint">${locz("Imposition.GroupSacrificeHint")}</p>
        </div>
        <div class="form-group">
          <label>${locz("Imposition.GroupFavoredSlots")}</label>
          <input type="number" name="favoredSlots" value="${Number(existing?.favoredSlots) || 0}" min="0" max="10" step="1" data-dtype="Number" />
          <p class="hint">${locz("Imposition.GroupFavoredSlotsHint")}</p>
        </div>
        <div class="form-group">
          <label>${locz("Imposition.GroupFavoredBonus")}</label>
          <input type="number" name="favoredBonus" value="${Number(existing?.favoredBonus) || 0}" min="-10" max="10" step="1" data-dtype="Number" />
          <p class="hint">${locz("Imposition.GroupFavoredBonusHint")}</p>
        </div>`,
      ok: { label: locz("Ports.Done"), icon: "fa-solid fa-check" }
    });
    if (!result) return null;
    const name = String(result.name ?? "").trim();
    if (!name) {
      ui.notifications.warn(locz("Imposition.GroupNeedName"));
      return null;
    }
    return {
      key: existing?.key,
      name,
      infamy: result.infamy,
      halves: result.halves || null,
      saleBonus: result.saleBonus,
      buyBonus: result.buyBonus,
      sacrifice: Boolean(result.sacrifice),
      favoredSlots: result.favoredSlots,
      favoredBonus: result.favoredBonus
    };
  }

  static async #onAddImpositionGroup() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const data = await ShipManager.#promptImpositionGroup();
    if (!data) return;
    await saveImpositionGroup(data);
    this.render();
  }

  static async #onEditImpositionGroup(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const current = impositionGroups().find((row) => row.key === target.dataset.key);
    if (!current) return;
    const data = await ShipManager.#promptImpositionGroup(current);
    if (!data) return;
    await saveImpositionGroup({ ...current, ...data, key: current.key });
    this.render();
  }

  static async #onDeleteImpositionGroup(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const current = impositionGroups().find((row) => row.key === target.dataset.key);
    if (!current) return;
    const count = allImpositions().filter((row) => row.tier === current.key).length;
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: locz("Imposition.DeleteGroup"), icon: "fa-solid fa-trash" },
      content: `<p>${loc("Imposition.DeleteGroupConfirm", {
        name: impositionGroupName(current),
        count
      })}</p>`
    });
    if (!confirmed) return;
    await removeImpositionGroup(current.key);
    this.render();
  }

  static async #onDeleteImposition(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const key = target.dataset.key;
    const current = allImpositions().find((row) => row.key === key);
    if (!current) return;
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: locz("Imposition.Delete"), icon: "fa-solid fa-trash" },
      content: `<p>${loc("Imposition.DeleteConfirm", { name: impositionName(current) })}</p>`
    });
    if (!confirmed) return;
    await removeImposition(key);
    this.render();
  }

  static #emptyPort(id, extra = {}) {
    return {
      id,
      name: locz("Ports.NewPort"),
      size: "smallTown",
      profile: "merchant",
      gained: 0,
      locked: false,
      playerNotes: "",
      notes: "",
      demand: [],
      glut: [],
      infamyDC: null,
      journalUuid: "",
      region: "",
      catalogKey: null,
      ...extra
    };
  }

  static async #onAddPort(event) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const crew = readCrew(this.party);
      const id = foundry.utils.randomID();
      const settlements = foundry.utils.deepClone(crew.settlements ?? {});
      settlements[id] = ShipManager.#emptyPort(id);
      await writeCrew(this.party, { settlements });
      this.editingPort = id;
      await this.render(false);
    });
  }

  static async #onAddCatalogPort(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    event?.preventDefault?.();
    const key = target.dataset.key;
    const entry = allCatalogPorts().find((p) => p.key === key);
    if (!entry) return;

    return this.#guard(target, async () => {
      const crew = readCrew(this.party);
      if (Object.values(crew.settlements ?? {}).some((p) => p.catalogKey === key)) return;

      const id = foundry.utils.randomID();
      const settlements = foundry.utils.deepClone(crew.settlements ?? {});
      const publicPort = {
        name: entry.name,
        size: entry.size,
        profile: entry.profile,
        catalogKey: key,
        region: entry.region || "",
        journalUuid: entry.journalUuid || ""
      };
      for (const field of PORT_GAZETTEER_FIELDS) {
        if (entry[field]) publicPort[field] = entry[field];
      }
      if (entry.marketSize) publicPort.marketSize = entry.marketSize;
      settlements[id] = ShipManager.#emptyPort(id, publicPort);
      await writeCrew(this.party, { settlements });

      const demand = [...(entry.demand ?? [])];
      const glut = [...(entry.glut ?? [])].filter((k) => !demand.includes(k));
      if (demand.length || glut.length || entry.notes) {
        this._secrets = await updatePortSecrets(this.party, id, {
          demand,
          glut,
          notes: entry.notes || ""
        });
      }

      ui.notifications.info(loc("Ports.Added", { name: settlements[id].name }));
      await this.render(false);
    });
  }

  static async #onExportPorts() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    downloadPorts(
      portsFromCrew(readCrew(this.party), readSecrets(this.party)),
      "sns-ports.json"
    );
  }

  static async #onImportPorts() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    try {
      const ports = await importPortFile();
      if (!ports) return;
      await addPortsToCrew(this.party, ports, { moorFirst: true });
      this.render();
    } catch (error) {
      console.error(`${MODULE_ID} | import ports`, error);
      ui.notifications.error(error.message);
    }
  }

  static async #onAddCatalogRegion() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const result = await foundry.applications.api.DialogV2.input({
      window: { title: locz("Ports.NewRegion"), icon: "fa-solid fa-plus" },
      content: `<div class="form-group">
        <label>${locz("Ports.NewRegion")}</label>
        <input type="text" name="label" placeholder="${foundry.utils.escapeHTML(locz("Ports.NewRegionPh"))}" />
      </div>`,
      ok: { label: locz("Ports.NewRegion"), icon: "fa-solid fa-check" }
    });
    if (!result) return;
    const created = await addCatalogRegion(result.label);
    if (created) this.render();
  }

  static async #onRemoveCatalogRegion(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const id = target.dataset.id;
    if (!id || isCoreRegion(id)) return;
    const name = regionLabel(id);
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: locz("Ports.RemoveRegion"), icon: "fa-solid fa-trash" },
      content: `<p>${loc("Ports.RemoveRegionConfirm", { name })}</p>`
    });
    if (!confirmed) return;
    await removeCatalogRegion(id);
    this.render();
  }

  static async #onRestoreHiddenPorts() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    await restoreHiddenPorts();
    this.render();
  }

  static async #onRestoreHiddenRegions() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    await restoreHiddenRegions();
    this.render();
  }

  static async #onHideCatalogRegion(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const id = target.dataset.id;
    if (!id) return;
    await setRegionHidden(id, true);
    this.render();
  }

  static async #onRenameRegion(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const id = target.dataset.id;
    if (!id) return;
    const config = readCatalogConfig();
    const current = regionLabel(id, config);
    const result = await foundry.applications.api.DialogV2.input({
      window: { title: locz("Ports.RenameRegion"), icon: "fa-solid fa-pen" },
      content: `<div class="form-group">
        <label>${foundry.utils.escapeHTML(current)}</label>
        <input type="text" name="label" value="${foundry.utils.escapeHTML(current)}" placeholder="${foundry.utils.escapeHTML(current)}" />
      </div>`,
      ok: { label: locz("Ports.SaveRegions"), icon: "fa-solid fa-check" }
    });
    if (!result) return;
    await setRegionLabel(id, result.label);
    this.render();
  }

  static async #onHideCatalogPort(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    event?.preventDefault?.();
    event?.stopPropagation?.();
    const key = target.dataset.key;
    const entry = allCatalogPorts().find((p) => p.key === key);
    if (!entry) return;
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: locz("Ports.HidePort"), icon: "fa-solid fa-eye-slash" },
      content: `<p>${loc("Ports.HidePortConfirm", { name: entry.name })}</p>`
    });
    if (!confirmed) return;
    await hideCatalogPort(key);
    this.render();
  }

  static async #onPickPortJournal(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    event?.preventDefault?.();
    const id = target.dataset.id;
    const crew = readCrew(this.party);
    if (!crew.settlements?.[id]) return;
    const journals = [...game.journal].filter((doc) => doc.testUserPermission(game.user, "OBSERVER"));
    if (!journals.length) return ui.notifications.warn(locz("Ports.JournalNone"));
    const current = crew.settlements[id].journalUuid;
    const options = [{ value: "", label: `— ${locz("Ports.JournalPh")} —`, selected: !current }];
    for (const journal of journals) {
      options.push({
        value: journal.uuid,
        label: journal.name,
        selected: journal.uuid === current
      });
      for (const page of journal.pages?.contents ?? []) {
        if (!page.testUserPermission?.(game.user, "OBSERVER")) continue;
        options.push({
          value: page.uuid,
          label: `— ${page.name}`,
          selected: page.uuid === current
        });
      }
    }
    const result = await foundry.applications.api.DialogV2.input({
      classes: ["sns-dialog"],
      window: { title: locz("Ports.JournalPick"), icon: "fa-solid fa-book" },
      content: `<div class="form-group"><label>${locz("Ports.Journal")}</label>${selectHTML("uuid", options)}</div>`,
      ok: { label: locz("Ports.JournalPick"), icon: "fa-solid fa-check" }
    });
    if (!result) return;
    await writeCrew(this.party, { settlements: { [id]: { journalUuid: String(result.uuid ?? "") } } });
    this.render();
  }

  static async #onOpenGazetteer(event, target) {
    event?.preventDefault?.();
    const id = target.dataset.id;
    if (!id) return;
    if (this.openGazetteers.has(id)) this.openGazetteers.delete(id);
    else this.openGazetteers.add(id);
    await this.render(false);
  }

  static async #onTogglePortNpcReveal(event, target) {
    event?.preventDefault?.();
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const portId = target.dataset.id;
    const key = target.dataset.key;
    return this.#guard(target, async () => {
      const crew = readCrew(this.party);
      const port = crew.settlements?.[portId];
      if (!port || !key) return;
      const revealed = { ...(port.npcRevealed ?? {}) };
      if (revealed[key]) delete revealed[key];
      else revealed[key] = true;
      crew.settlements[portId] = { ...port, npcRevealed: revealed };
      await persistPublicCrew(this.party, crew);
      await this.render(false);
    });
  }

  #portNpcEntries(port) {
    const catalog = catalogPort(port.catalogKey);
    return parsePortNpcs(gazetteerValue(port, catalog, "npcs")).map((npc) => ({
      ...npc,
      uuid: String(port.npcLinks?.[npc.key] ?? "").trim(),
      revealed: port.npcRevealed?.[npc.key] === true
    }));
  }

  #formatPortNpc(entry) {
    const name = String(entry.name ?? "").trim();
    const detail = String(entry.detail ?? "").trim();
    if (!name) return "";
    return detail ? `${name} ${detail}` : name;
  }

  async #writePortNpcs(portId, entries) {
    const crew = readCrew(this.party);
    const port = crew.settlements?.[portId];
    if (!port) return;
    const kept = entries.filter((entry) => this.#formatPortNpc(entry));
    const links = {};
    const revealed = {};
    kept.forEach((entry, index) => {
      const key = String(index);
      if (entry.uuid) links[key] = entry.uuid;
      if (entry.revealed) revealed[key] = true;
    });
    crew.settlements[portId] = {
      ...port,
      npcs: kept.map((entry) => this.#formatPortNpc(entry)).join("; ").slice(0, 1500),
      npcLinks: links,
      npcRevealed: revealed
    };
    await persistPublicCrew(this.party, crew);
  }

  async #savePortNpcLink(portId, key, uuid) {
    const crew = readCrew(this.party);
    const port = crew.settlements?.[portId];
    if (!port) return;
    const links = { ...(port.npcLinks ?? {}) };
    if (uuid) links[key] = uuid;
    else delete links[key];
    crew.settlements[portId] = { ...port, npcLinks: links };
    await persistPublicCrew(this.party, crew);
  }

  static async #onAddPortNpc(event, target) {
    event?.preventDefault?.();
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const portId = target.dataset.id;
    return this.#guard(target, async () => {
      const port = readCrew(this.party).settlements?.[portId];
      if (!port) return;
      const entries = this.#portNpcEntries(port);
      entries.push({
        key: String(entries.length),
        name: locz("Ports.Gazetteer.NewNpc"),
        detail: "",
        uuid: "",
        revealed: false
      });
      await this.#writePortNpcs(portId, entries);
      await this.render(false);
    });
  }

  static async #onDeletePortNpc(event, target) {
    event?.preventDefault?.();
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const portId = target.dataset.id;
    const key = target.dataset.key;
    return this.#guard(target, async () => {
      const port = readCrew(this.party).settlements?.[portId];
      if (!port) return;
      const entries = this.#portNpcEntries(port).filter((npc) => npc.key !== key);
      await this.#writePortNpcs(portId, entries);
      await this.render(false);
    });
  }

  static async #onUnlinkPortNpc(event, target) {
    event?.preventDefault?.();
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    return this.#guard(target, async () => {
      await this.#savePortNpcLink(target.dataset.id, target.dataset.key, "");
      await this.render(false);
    });
  }

  async #onDropPortNpc(event, row) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const payload = dragEventData(event);
    const uuid = String(payload?.uuid ?? "").trim();
    const doc = uuid ? await fromUuid(uuid).catch(() => null) : null;
    const actor = doc?.documentName === "Actor" ? doc : doc?.actor ?? null;
    if (!actor || actor.type === "party") return ui.notifications.warn(locz("Roster.NotActor"));
    return this.#guard(row, async () => {
      const portId = row.dataset.id;
      const key = row.dataset.key;
      if (!key) {
        const port = readCrew(this.party).settlements?.[portId];
        if (!port) return;
        const entries = this.#portNpcEntries(port);
        entries.push({
          key: String(entries.length),
          name: actor.name,
          detail: "",
          uuid: actor.uuid,
          revealed: false
        });
        await this.#writePortNpcs(portId, entries);
      } else {
        await this.#savePortNpcLink(portId, key, actor.uuid);
      }
      await this.render(false);
    });
  }

  static async #onBuyDirect(event) {
    event?.preventDefault?.();
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    return this.#guard(null, async () => {
      const crew = readCrew(this.party);
      if (!crew.currentPort || !crew.settlements?.[crew.currentPort]) {
        return ui.notifications.warn(locz("Plunder.PickPort"));
      }
      const port = crew.settlements[crew.currentPort];
      const level = averagePartyLevel(this.party);
      const prices = {};
      let picked = false;
      const options = CARGO_KEYS.map((key) => {
        const buy = buyUnitGold(this.party, crew, crew.currentPort, key, {
          secrets: this._secrets,
          level
        });
        if (!buy?.terms?.buyable) {
          return {
            value: key,
            label: `${locz(`Cargo.${key}.Name`)} — ${locz("Plunder.NoBuy")}`,
            disabled: true
          };
        }
        prices[key] = buy.gold;
        const row = {
          value: key,
          label: `${locz(`Cargo.${key}.Name`)} — ${buy.gold} ${locz("Field.GP")}`,
          selected: !picked
        };
        picked = true;
        return row;
      });
      const start = options.find((row) => !row.disabled)?.value;
      const result = await foundry.applications.api.DialogV2.input({
        classes: ["sns-dialog"],
        window: { title: locz("Plunder.DirectBuy"), icon: "fa-solid fa-cart-plus" },
        position: { width: 480 },
        content: `
        <p class="hint">${locz("Plunder.DirectBuyHint")}</p>
        <p><strong>${locz("Field.Port")}:</strong> ${foundry.utils.escapeHTML(port.name)}</p>
        <div class="form-group"><label>${locz("Field.Cargo")}</label>${selectHTML("category", options)}</div>
        <div class="form-group"><label>${locz("Field.Count")}</label>
          <input type="number" name="count" value="1" min="1" step="1" data-dtype="Number" /></div>
        <div class="form-group"><label>${locz("Plunder.DirectSellGold")}</label>
          <input type="number" name="gold" value="${prices[start] ?? 0}" min="0" step="1" data-dtype="Number" /></div>`,
        ok: { label: locz("Plunder.DirectBuy"), icon: "fa-solid fa-coins" },
        render: (_event, dialog) => {
          const root = dialog.element;
          const category = root?.querySelector("[name=category]");
          const gold = root?.querySelector("[name=gold]");
          if (!category || !gold) return;
          let touched = false;
          gold.addEventListener("input", () => {
            touched = true;
          });
          category.addEventListener("change", () => {
            if (touched) return;
            gold.value = String(prices[category.value] ?? 0);
          });
        }
      });
      if (!result) return;
      const count = Math.max(1, Math.trunc(Number(result.count) || 0));
      const fallback = prices[result.category] ?? 0;
      const gold =
        result.gold === "" || result.gold == null
          ? fallback
          : Math.max(0, Math.round(Number(result.gold) || 0));
      const bought = await buyDirect(this.party, {
        category: result.category,
        count,
        gold
      });
      if (bought) await this.render(false);
    });
  }

  static async #onOpenPortJournal(event, target) {
    const uuid = target.dataset.uuid || readCrew(this.party).settlements?.[target.dataset.id]?.journalUuid;
    if (!uuid) return;
    await openLinkedJournal(uuid);
  }

  static async #onDeletePort(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    event?.preventDefault?.();
    const id = target.dataset.id;
    return this.#guard(target, async () => {
      const crew = readCrew(this.party);
      const port = crew.settlements?.[id];
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: locz("Ports.Delete"), icon: "fa-solid fa-trash" },
        content: `<p>${loc("Ports.DeleteConfirm", { name: port?.name ?? "" })}</p>`
      });
      if (!confirmed) return;

      if (this.editingPort === id) this.editingPort = null;

      const secrets = readSecrets(this.party);
      if (secrets.offer?.settlementId === id) {
        await transact("clearSaleOffer", { partyId: this.party.id });
      }
      if (secrets.buyOffer?.settlementId === id) {
        await transact("clearBuyOffer", { partyId: this.party.id });
      }

      const settlements = foundry.utils.deepClone(crew.settlements ?? {});
      delete settlements[id];
      const Replacement = foundry.data.operators.ForcedReplacement;
      await writeCrew(this.party, {
        settlements: Replacement.create(settlements),
        favoredPorts: crew.favoredPorts.filter((p) => p !== id),
        currentPort: crew.currentPort === id ? null : crew.currentPort,
        offer: crew.offer?.settlementId === id ? null : crew.offer,
        buyOffer: crew.buyOffer?.settlementId === id ? null : crew.buyOffer
      });
      await removePortSecrets(this.party, id);
      this._secrets = readSecrets(this.party);
      await this.render(false);
    });
  }

  static async #onResetPortLimit(event, target) {
    event?.preventDefault?.();
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    return this.#guard(target, async () => {
      const id = target?.dataset.id;
      if (!id) return;
      const result = await transact("resetPortLimit", {
        partyId: this.party.id,
        settlementId: id
      });
      if (!result.ok) {
        notifyTransactionError(result.error);
        return;
      }
      await this.render(false);
    });
  }

  static async #onSetCurrentPort(event, target) {
    event?.preventDefault?.();
    return this.#guard(target, async () => {
      const id = target.dataset.id;
      const result = await transact("setCurrentPort", {
        partyId: this.party.id,
        portId: id
      });
      if (!result.ok) return;
      if (result.offerCleared) ui.notifications.info(locz("Plunder.OfferCleared"));
      await this.render(false);
    });
  }

  static async #onToggleFavored(event, target) {
    event?.preventDefault?.();
    return this.#guard(target, async () => {
      const id = target.dataset.id;
      const result = await transact("toggleFavored", {
        partyId: this.party.id,
        portId: id
      });
      if (result.ok) await this.render(false);
    });
  }

  static async #onToggleTag(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    event?.preventDefault?.();
    const { id, category, tag } = target.dataset;
    if (!["demand", "glut"].includes(tag) || !CARGO_KEYS.includes(category)) return;
    return this.#guard(target, async () => {
      const crew = readCrew(this.party);
      if (!crew.settlements?.[id]) return;

      const sec = secretPort(this._secrets, id);
      const list = new Set(tag === "demand" ? sec.demand : sec.glut);
      const other = new Set(tag === "demand" ? sec.glut : sec.demand);
      if (list.has(category)) {
        list.delete(category);
      } else {
        list.add(category);
        other.delete(category);
      }

      this._secrets = await updatePortSecrets(this.party, id, {
        demand: tag === "demand" ? [...list] : [...other],
        glut: tag === "glut" ? [...list] : [...other]
      });
      await publishPortRumors(this.party, id, this._secrets);
      await this.render(false);
    });
  }

  static async #onRumorClick(event, chip) {
    if (!game.user.isGM) return;
    const portId = chip.dataset.portId;
    const category = chip.dataset.category;
    const kind = chip.dataset.kind;
    const fake = chip.dataset.fake === "true";
    if (!portId || !CARGO_KEYS.includes(category) || !["demand", "glut"].includes(kind)) return;
    return this.#guard(chip, async () => {
      const sec = secretPort(this._secrets, portId);
      if (fake) {
        const field = kind === "demand" ? "falseDemand" : "falseGlut";
        this._secrets = await updatePortSecrets(this.party, portId, {
          [field]: (sec[field] ?? []).filter((key) => key !== category)
        });
      } else {
        const field = kind === "demand" ? "revealedDemand" : "revealedGlut";
        const next = new Set(sec[field] ?? []);
        const patch = {};
        if (next.has(category)) {
          next.delete(category);
          patch[field] = [...next];
        } else {
          next.add(category);
          patch[field] = [...next];
          const otherRevealed = kind === "demand" ? "revealedGlut" : "revealedDemand";
          const otherFalse = kind === "demand" ? "falseGlut" : "falseDemand";
          patch[otherRevealed] = (sec[otherRevealed] ?? []).filter((key) => key !== category);
          patch[otherFalse] = (sec[otherFalse] ?? []).filter((key) => key !== category);
        }
        this._secrets = await updatePortSecrets(this.party, portId, patch);
      }
      await publishPortRumors(this.party, portId, this._secrets);
      await this.render(false);
    });
  }

  static async #onAddFalseRumor(portId) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    if (!portId) return;
    return this.#guard(null, async () => {
      const sec = secretPort(this._secrets, portId);
      const result = await foundry.applications.api.DialogV2.input({
        window: { title: locz("Ports.FalseRumor"), icon: "fa-solid fa-comment-dots" },
        content: `
          <p class="hint">${locz("Ports.FalseRumorHint")}</p>
          <div class="form-group"><label>${locz("Field.Cargo")}</label>
            ${selectHTML(
              "category",
              CARGO_KEYS.map((key) => ({ value: key, label: locz(`Cargo.${key}.Name`) }))
            )}</div>
          <div class="form-group"><label>${locz("Ports.RumorsEdit")}</label>
            ${selectHTML("kind", [
              { value: "demand", label: locz("Ports.IntelDemand") },
              { value: "glut", label: locz("Ports.IntelGlut") }
            ])}</div>`,
        ok: { label: locz("Ports.FalseRumorAdd"), icon: "fa-solid fa-plus" }
      });
      if (!result) return;
      const category = String(result.category ?? "");
      const kind = String(result.kind ?? "");
      if (!CARGO_KEYS.includes(category) || !["demand", "glut"].includes(kind)) return;
      const truth = kind === "demand" ? sec.demand : sec.glut;
      if ((truth ?? []).includes(category)) {
        return ui.notifications.warn(locz("Ports.FalseRumorTrue"));
      }
      const field = kind === "demand" ? "falseDemand" : "falseGlut";
      const other = kind === "demand" ? "falseGlut" : "falseDemand";
      const revealedOther = kind === "demand" ? "revealedGlut" : "revealedDemand";
      this._secrets = await updatePortSecrets(this.party, portId, {
        [field]: [...new Set([...(sec[field] ?? []), category])],
        [other]: (sec[other] ?? []).filter((key) => key !== category),
        [revealedOther]: (sec[revealedOther] ?? []).filter((key) => key !== category)
      });
      await publishPortRumors(this.party, portId, this._secrets);
      await this.render(false);
    });
  }

  static async #onPayCrew(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const crew = readCrew(this.party);
      const debt = Number(crew.crewDebt) || 0;
      if (debt <= 0) return ui.notifications.info(locz("Crew.NoDebt"));

      const stock = { ...crew.plunder };
      const rows = CARGO_KEYS.filter((k) => (stock[k] ?? 0) > 0)
        .map(
          (k) => `<div class="form-group">
          <label>${locz(`Cargo.${k}.Name`)} <span class="hint">(${stock[k]})</span></label>
          <input type="number" name="${k}" value="0" min="0" max="${stock[k]}" step="1" data-dtype="Number" />
        </div>`
        )
        .join("");
      if (!rows) return ui.notifications.warn(locz("Plunder.Empty"));

      const result = await foundry.applications.api.DialogV2.input({
        classes: ["sns-dialog"],
        window: { title: locz("Crew.Payment"), icon: "fa-solid fa-users" },
        content: `<p>${loc("Crew.DebtHint", { debt })}</p>${rows}`,
        ok: { label: locz("Crew.Pay"), icon: "fa-solid fa-coins" }
      });
      if (!result) return;

      // Нельзя отдать больше, чем лежит в трюме.
      const amounts = {};
      for (const key of CARGO_KEYS) {
        const requested = Math.trunc(Number(result[key]) || 0);
        if (requested > 0) amounts[key] = Math.min(requested, Number(stock[key]) || 0);
      }
      if (!Object.keys(amounts).length) {
        return ui.notifications.warn(locz("Crew.NothingSelected"));
      }

      const paid = await payCrew(this.party, amounts);
      if (paid) await this.render(false);
    });
  }

  static async #onPlunderHelp(event) {
    event?.preventDefault?.();
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    await foundry.applications.api.DialogV2.prompt({
      classes: ["sns-dialog"],
      window: { title: locz("Plunder.HelpTitle"), icon: "fa-solid fa-circle-question" },
      position: { width: 560 },
      content: `<div class="sns-plunder-help">
        <p>${locz("Plunder.HelpLead")}</p>
        <p>${locz("Plunder.HelpDC")}</p>
        <p>${locz("Plunder.HelpPrice")}</p>
        <p>${locz("Plunder.HelpMarket")}</p>
        <p>${locz("Plunder.HelpDeal")}</p>
        <p>${locz("Plunder.HelpGM")}</p>
      </div>`,
      ok: { label: locz("Plunder.HelpClose"), icon: "fa-solid fa-check" }
    });
  }

  static async #onBuyPlunder(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const crew = readCrew(this.party);
      if (!crew.currentPort || !crew.settlements?.[crew.currentPort]) {
        return ui.notifications.warn(locz("Plunder.PickPort"));
      }

      const members = officerActors(this.party);
      if (!members.length) return ui.notifications.warn(locz("Warning.NoMembers"));
      if (!membersHaveSkills(members)) return ui.notifications.warn(locz("Plunder.NoSkill"));

      const port = crew.settlements[crew.currentPort];
      const isGM = game.user.isGM;
      const level = averagePartyLevel(this.party);
      let picked = false;
      const available = CARGO_KEYS.map((k) => {
        const name = locz(`Cargo.${k}.Name`);
        if (isGM) {
          const buy = buyUnitGold(this.party, crew, crew.currentPort, k, {
            secrets: this._secrets,
            level
          });
          if (!buy?.terms?.buyable) {
            return {
              value: k,
              label: `${name} — ${locz("Plunder.NoBuy")}`,
              disabled: true
            };
          }
        }
        const row = {
          value: k,
          label: name,
          selected: !picked
        };
        picked = true;
        return row;
      });

      const hint = isGM
        ? locz("Plunder.BuyHint")
        : `${locz("Plunder.BuyHint")} ${locz("Plunder.BuyHintPlayer")}`;
      const result = await foundry.applications.api.DialogV2.input({
        classes: ["sns-dialog"],
        window: { title: locz("Plunder.Buy"), icon: "fa-solid fa-cart-plus" },
        position: { width: 480 },
        content: `
        <p class="hint">${hint}</p>
        <p><strong>${locz("Field.Port")}:</strong> ${port.name}</p>
        ${actorSkillPickerHTML(members)}
        <div class="form-group"><label>${locz("Field.Cargo")}</label>
          ${selectHTML("category", available)}</div>`,
        render: (_event, dialog) => bindActorSkillPicker(dialog, members, plunderStatistics),
        ok: { label: locz("Field.Roll"), icon: "fa-solid fa-dice-d20" }
      });
      if (!result) return;

      const actor = game.actors.get(result.actorId);
      const skill = String(result.skill ?? "");
      if (!actor) return ui.notifications.warn(locz("Warning.NoMembers"));
      const bought = await bargainBuyPlunder({
        party: this.party,
        actor,
        category: result.category,
        skill
      });
      if (bought) await this.render(false);
    });
  }

  static async #onSellOffer(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const crew = readCrew(this.party);
      if (!crew.offer) return;
      // Категорию не берём из DOM: продаётся только то, что записано в предложении.
      const sold = await sellAtLastOffer({ party: this.party, category: crew.offer.category });
      if (sold) await this.render(false);
    });
  }

  static async #onBuyOffer(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const bought = await buyAtLastOffer({ party: this.party });
      if (bought) await this.render(false);
    });
  }

  static async #onClearBuyOffer(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const cleared = await clearBuyOffer(this.party);
      if (cleared) await this.render(false);
    });
  }

  static async #onClearOffer(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const cleared = await clearSaleOffer(this.party);
      if (cleared) await this.render(false);
    });
  }

  static async #onSacrifice(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const gained = await sacrificeForDisrepute(this.party);
      if (gained != null) await this.render(false);
    });
  }

  static async #onEditPort(event, target) {
    if (!game.user.isGM) return;
    const id = target.dataset.id;
    this.editingPort = this.editingPort === id ? null : id;
    this.render();
  }

  static async #onRollDaring(event) {
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const crew = readCrew(this.party);
      const members = officerActors(this.party);
      if (!members.length) return ui.notifications.warn(locz("Warning.NoMembers"));
      if (crew.infamy <= crew.disrepute) {
        return ui.notifications.warn(locz("Award.Daring.NoRoom"));
      }

      if (!membersHaveSkills(members)) return ui.notifications.warn(locz("Warning.NoMembers"));

      const content = `
      <p class="hint">${locz("Daring.RollHint")}</p>
      ${actorSkillPickerHTML(members)}
      ${game.user.isGM ? `<div class="form-group"><label>${locz("Field.DC")}</label><input type="number" name="dc" value="${defaultDaringDC(this.party)}" data-dtype="Number" /></div>` : ""}`;

      const result = await foundry.applications.api.DialogV2.input({
        classes: ["sns-dialog"],
        window: { title: locz("Daring.Activity"), icon: "fa-solid fa-skull" },
        position: { width: 460 },
        content,
        render: (_event, dialog) => bindActorSkillPicker(dialog, members, infamyStatistics),
        ok: { label: locz("Field.Roll"), icon: "fa-solid fa-dice-d20" }
      });
      if (!result) return;

      const actor = game.actors.get(result.actorId);
      const skill = String(result.skill ?? "");
      if (!actor) return ui.notifications.warn(locz("Warning.NoMembers"));

      await attemptDaring({
        party: this.party,
        actor,
        skill,
        dc: game.user.isGM && result.dc ? Number(result.dc) : null
      });
      await this.render(false);
    });
  }

  async #onDropCatalog(event, group) {
    if (!game.user.isGM) return;
    const data = parseCatalogDrag(event);
    const regionId = group.dataset.region;
    if (!data || !regionId) return;
    if (data.sns === "catalog-port" && data.key) {
      const moved = await moveCatalogPort(data.key, regionId, this.party);
      if (moved) this.render();
      return;
    }
    if (data.sns === "catalog-region" && data.id) {
      const moved = await reorderRegions(data.id, regionId);
      if (moved) this.render();
    }
  }

  async #onDropPortJournal(event, field) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const id = field.dataset.portJournal;
    if (!id) return;
    const crew = readCrew(this.party);
    if (!crew.settlements?.[id]) return;
    const payload = dragEventData(event);
    const uuid = String(payload?.uuid ?? "").trim();
    if (!uuid) return;
    const doc = await fromUuid(uuid).catch(() => null);
    if (!isJournalDocument(doc)) return ui.notifications.warn(locz("Ports.JournalDropNeed"));
    return this.#guard(field, async () => {
      await writeCrew(this.party, { settlements: { [id]: { journalUuid: uuid } } });
      await this.render(false);
    });
  }

  async #onDropRoster(event) {
    if (!canEditCrew(this.party)) return;
    let payload = null;
    try {
      payload =
        foundry.applications.ux.TextEditor?.implementation?.getDragEventData?.(event) ??
        JSON.parse(event.dataTransfer.getData("text/plain") || "null");
    } catch {
      payload = null;
    }

    let actor = null;
    if (payload?.uuid) {
      const doc = await fromUuid(payload.uuid).catch(() => null);
      actor = doc?.documentName === "Actor" ? doc : doc?.actor ?? null;
    } else if (payload?.type === "Actor" && payload.actorId) {
      actor = game.actors.get(payload.actorId);
    }

    if (!actor) return ui.notifications.warn(locz("Roster.NotActor"));
    if (actor.id === this.party?.id) return;

    return this.#guard(null, async () => {
      const result = await transact("addRoster", {
        partyId: this.party.id,
        actorUuid: actor.uuid
      });
      if (result.ok) await this.render(false);
    });
  }

  static async #onOpenActor(event, target) {
    const uuid = target.dataset.uuid;
    if (!uuid) return;
    const actor = await fromUuid(uuid).catch(() => null);
    if (!actor) return ui.notifications.warn(locz("Roster.Missing"));
    const sheet = actor.sheet;
    if (!sheet) return;
    try {
      sheet.render({ force: true });
    } catch {
      sheet.render(true);
    }
  }

  static async #onRemoveRoster(event, target) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    if (!canEditCrew(this.party)) return;
    const id = target.dataset.rosterId ?? target.dataset.id;
    if (!id) return;
    return this.#guard(target, async () => {
      const crew = readCrew(this.party);
      const row = (crew.roster ?? []).find((entry) => entry.id === id);
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: locz("Roster.Remove"), icon: "fa-solid fa-user-minus" },
        content: `<p>${loc("Roster.RemoveConfirm", { name: row?.name || locz("Roster.Missing") })}</p>`
      });
      if (!confirmed) return;
      const result = await transact("removeRoster", {
        partyId: this.party.id,
        rosterId: id
      });
      if (result.ok) await this.render(false);
    });
  }

  static async #onClearLog(event) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    event?.preventDefault?.();
    return this.#guard(null, async () => {
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: locz("Log.Clear"), icon: "fa-solid fa-trash" },
        content: `<p>${locz("Log.ClearConfirm")}</p>`
      });
      if (!confirmed) return;
      await writeCrew(this.party, { log: [] });
      await this.render(false);
    });
  }

  static async #onDeleteLogEntry(event, target) {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    event?.preventDefault?.();
    const entryId = String(target?.dataset?.entryId ?? "");
    if (!entryId) return;
    return this.#guard(target, async () => {
      const crew = readCrew(this.party);
      const entry = (crew.log ?? []).find((row) => String(row.id ?? "") === entryId);
      if (!entry) return ui.notifications.warn(locz("Log.DeleteMissing"));
      const preview = foundry.utils.escapeHTML(
        String(entry.text ?? "").replace(/\s*\(\d+%\)/g, "").slice(0, 160) || locz("Log.Empty")
      );
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: locz("Log.Delete"), icon: "fa-solid fa-trash" },
        content: `<p>${loc("Log.DeleteConfirm", { text: preview })}</p>`
      });
      if (!confirmed) return;
      await writeCrew(this.party, {
        log: (crew.log ?? []).filter((row) => String(row.id ?? "") !== entryId)
      });
      await this.render(false);
    });
  }

  static async #onExportLog() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    const party = this.party;
    const crew = readCrew(party);
    const secrets = readSecrets(party);
    const safeName = String(party.name ?? "crew")
      .replace(/[^\w\-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "crew";
    const payload = {
      schema: "sns-crew",
      version: 1,
      exportedAt: new Date().toISOString(),
      party: { id: party.id, name: party.name },
      treasury: partyTreasuryGold(party),
      crew,
      secrets
    };
    saveDataToFile(JSON.stringify(payload, null, 2), "text/json", `sns-crew-${safeName}.json`);
    ui.notifications.info(locz("Log.Exported"));
  }

  static async #onImportLog() {
    if (!game.user.isGM) return ui.notifications.warn(locz("Warning.GMOnly"));
    return this.#guard(null, async () => {
      const file = await pickCrewJournalFile();
      if (!file) return;
      let parsed;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        return ui.notifications.warn(locz("Log.ImportInvalid"));
      }
      const snapshot = parsed?.schema === "sns-crew" ? parsed : parsed?.crew ? parsed : null;
      if (!snapshot?.crew || typeof snapshot.crew !== "object") {
        return ui.notifications.warn(locz("Log.ImportInvalid"));
      }
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: locz("Log.Import"), icon: "fa-solid fa-file-import" },
        content: `<p>${locz("Log.ImportConfirm")}</p>`
      });
      if (!confirmed) return;
      const result = await transact("importCrewJournal", {
        partyId: this.party.id,
        snapshot
      });
      if (!result.ok) return;
      ui.notifications.info(locz("Log.Imported"));
      await this.render(false);
    });
  }

  static async #onAddLogNote(event) {
    event?.preventDefault?.();
    if (!canUserViewParty(this.party, game.user)) {
      return ui.notifications.warn(locz("Warning.NoPermission"));
    }
    return this.#guard(null, async () => {
      const input = this.element?.querySelector("[name=logNote]");
      const text = String(input?.value ?? "").trim();
      if (!text) return ui.notifications.warn(locz("Log.NoteEmpty"));
      const result = await transact("addLogNote", {
        partyId: this.party.id,
        text
      });
      if (result.ok) {
        if (input) input.value = "";
        await this.render(false);
      }
    });
  }
}

async function pickCrewJournalFile() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.click();
  });
}

/** Открывает окно управления кораблём для указанной (или активной) партии. */
export function openShipManager(party = null) {
  const target = resolveParty(party);
  if (!target) {
    ui.notifications.warn(locz("Warning.NoParty"));
    return null;
  }

  const existing = foundry.applications.instances.get(`sns-ship-manager-${target.id}`);
  if (existing) return existing.render({ force: true });

  return new ShipManager({ party: target, id: `sns-ship-manager-${target.id}` }).render({ force: true });
}

/** Обновляет открытые окна при изменении данных партии. */
export function registerShipManagerHooks() {
  onPartyRefresh((partyId) => {
    if (!partyId) return;
    const app = foundry.applications.instances.get(`sns-ship-manager-${partyId}`);
    if (!app) return;
    app.render(false);
  });

  const refreshPartySheet = (partyId) => {
    if (!partyId) return;
    foundry.applications.instances.get(`sns-ship-manager-${partyId}`)?.render(false);
  };

  const refreshIfPartyItem = (item) => {
    const parent = item?.parent;
    if (parent?.type === "party") refreshPartySheet(parent.id);
  };
  Hooks.on("createItem", refreshIfPartyItem);
  Hooks.on("updateItem", refreshIfPartyItem);
  Hooks.on("deleteItem", refreshIfPartyItem);

  Hooks.on("updateActor", (actor, changes) => {
    if (actor.type === "party") {
      const crewChanged = foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`);
      const coinsChanged =
        foundry.utils.hasProperty(changes, "system.currency") ||
        foundry.utils.hasProperty(changes, "system.coins");
      if (!crewChanged && !coinsChanged) return;
      foundry.applications.instances.get(`sns-ship-manager-${actor.id}`)?.render(false);
      for (const app of foundry.applications.instances.values()) {
        if (app?.actor?.id === actor.id) app.render(false);
      }
      for (const app of Object.values(ui.windows ?? {})) {
        if (app?.actor?.id === actor.id) app.render(false);
      }
      return;
    }

    const levelChanged =
      foundry.utils.hasProperty(changes, "system.details.level") ||
      foundry.utils.hasProperty(changes, "system.details.level.value");
    if (!levelChanged) return;
    for (const app of foundry.applications.instances.values()) {
      if (!(app instanceof ShipManager)) continue;
      if (officerActors(app.party).some((member) => member.id === actor.id)) app.render(false);
    }
  });

  Hooks.on("renderChatMessageHTML", (message, html) => {
    const saleCard = message.getFlag(MODULE_ID, "saleCard") ?? null;
    for (const button of html.querySelectorAll("[data-sns-sale-action]")) {
      if (!saleCard || saleCard.sold === true) {
        button.disabled = true;
        continue;
      }
      button.addEventListener("click", async (event) => {
        event.preventDefault();
        if (button.disabled) return;
        const party = game.actors.get(saleCard.partyId);
        if (!party) return ui.notifications.warn(locz("Warning.NoParty"));
        if (!canEditCrew(party)) {
          return ui.notifications.warn(locz("Warning.NoPermission"));
        }

        button.disabled = true;
        try {
          // Данные берутся только из флага сообщения и состояния предложения.
          const sold = await sellAtLastOffer({
            party,
            messageId: message.id
          });
          if (sold) {
            foundry.applications.instances.get(`sns-ship-manager-${party.id}`)?.render(false);
          } else {
            button.disabled = false;
          }
        } catch (error) {
          console.error(`${MODULE_ID} | принятие предложения`, error);
          button.disabled = false;
        }
      });
    }

    const buyCard = message.getFlag(MODULE_ID, "buyCard") ?? null;
    for (const button of html.querySelectorAll("[data-sns-buy-action]")) {
      if (!buyCard || buyCard.bought === true) {
        button.disabled = true;
        continue;
      }
      button.addEventListener("click", async (event) => {
        event.preventDefault();
        if (button.disabled) return;
        const party = game.actors.get(buyCard.partyId);
        if (!party) return ui.notifications.warn(locz("Warning.NoParty"));
        if (!canEditCrew(party)) {
          return ui.notifications.warn(locz("Warning.NoPermission"));
        }

        button.disabled = true;
        try {
          const bought = await buyAtLastOffer({
            party,
            messageId: message.id
          });
          if (bought) {
            foundry.applications.instances.get(`sns-ship-manager-${party.id}`)?.render(false);
          } else {
            button.disabled = false;
          }
        } catch (error) {
          console.error(`${MODULE_ID} | принятие покупки`, error);
          button.disabled = false;
        }
      });
    }

    const infamyCard = message.getFlag(MODULE_ID, "infamyCard") ?? null;
    for (const button of html.querySelectorAll("[data-sns-infamy-action='reroll']")) {
      if (infamyCard?.rerolled === true) {
        button.disabled = true;
        continue;
      }
      button.addEventListener("click", async (event) => {
        event.preventDefault();
        if (button.disabled) return;
        button.disabled = true;
        try {
          const result = await rerollInfamy(message);
          if (!result) button.disabled = false;
        } catch (error) {
          console.error(`${MODULE_ID} | переброс дурной славы`, error);
          button.disabled = false;
        }
      });
    }
  });
}
