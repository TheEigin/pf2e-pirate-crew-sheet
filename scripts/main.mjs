import { MODULE_ID, MODULE_PATH } from "./constants.mjs";
import { registerSettings } from "./settings.mjs";
import { registerSocket } from "./socket.mjs";
import { registerTransactionHandlers } from "./transactions.mjs";
import { migrateAllPartySecrets } from "./secrets.mjs";
import { sanitizeWorldPortLibrary } from "./port-library.mjs";
import { contentApi } from "./content/registry.mjs";
import { seedMacroPack } from "./macros.mjs";
import { registerInjuryHooks, applyInjury, promptInjury, rollInjury, rollInjuryTable, injurySummary } from "./injury.mjs";
import { openShipManager, ShipManager, registerShipManagerHooks } from "./apps/ship-manager.mjs";
import { registerPartyButton } from "./ui/party-button.mjs";
import {
  adjustPlunder,
  adjustScores,
  attemptDaring,
  buyImposition,
  clearSaleOffer,
  grantDisrepute,
  grantInfamy,
  influenceInfamy,
  payCrew,
  promptAwardInfamy,
  promptAwardPlunder,
  rerollInfamy,
  sacrificeForDisrepute,
  sellAtLastOffer,
  sellDirect,
  sellPlunder,
  spendPlunder,
  buyPlunder,
  rollShipSpellAttack,
  rollShipSpellSave
} from "./activities.mjs";
import { readCrew, resolveParty, writeCrew } from "./crew.mjs";

Hooks.once("init", () => {
  registerSettings();
  registerTransactionHandlers();
  registerPartyButton();
  registerInjuryHooks();
  registerShipManagerHooks();

  foundry.applications.handlebars.loadTemplates([
    `${MODULE_PATH}/templates/ship-manager/overview.hbs`,
    `${MODULE_PATH}/templates/ship-manager/infamy.hbs`,
    `${MODULE_PATH}/templates/ship-manager/plunder.hbs`,
    `${MODULE_PATH}/templates/ship-manager/ports.hbs`,
    `${MODULE_PATH}/templates/ship-manager/impositions.hbs`,
    `${MODULE_PATH}/templates/ship-manager/log.hbs`,
    `${MODULE_PATH}/templates/chat/award.hbs`,
    `${MODULE_PATH}/templates/chat/plunder.hbs`,
    `${MODULE_PATH}/templates/chat/infamy.hbs`,
    `${MODULE_PATH}/templates/chat/threshold.hbs`,
    `${MODULE_PATH}/templates/chat/imposition.hbs`,
    `${MODULE_PATH}/templates/chat/spell-save.hbs`,
    `${MODULE_PATH}/templates/chat/injury.hbs`
  ]);

  Handlebars.registerHelper("snsSigned", (value) => {
    const n = Number(value) || 0;
    return n > 0 ? `+${n}` : String(n);
  });

  const api = {
    openShipManager,
    ShipManager,
    injury: { prompt: promptInjury, roll: rollInjury, rollTable: rollInjuryTable, apply: applyInjury, summary: injurySummary },
    crew: { read: readCrew, write: writeCrew, party: resolveParty },
    infamy: {
      grant: grantInfamy,
      grantDisrepute,
      influence: influenceInfamy,
      adjust: adjustScores,
      sacrifice: sacrificeForDisrepute,
      award: promptAwardInfamy,
      daring: attemptDaring,
      reroll: rerollInfamy
    },
    plunder: {
      adjust: adjustPlunder,
      spend: spendPlunder,
      sell: sellPlunder,
      sellDirect,
      sellOffer: sellAtLastOffer,
      clearOffer: clearSaleOffer,
      buy: buyPlunder,
      award: promptAwardPlunder,
      payCrew
    },
    impositions: { buy: buyImposition },
    ship: { spellAttack: rollShipSpellAttack, spellSave: rollShipSpellSave },
    macros: { seed: seedMacroPack },
    content: contentApi
  };

  game.modules.get(MODULE_ID).api = api;
  globalThis.PirateCrewSheet = api;
});

Hooks.once("setup", () => {
  Hooks.callAll(`${MODULE_ID}.registerContent`, contentApi);
});

Hooks.on("ready", async () => {
  registerSocket();
  if (!game.user.isGM) return;

  try {
    await migrateAllPartySecrets();
    await sanitizeWorldPortLibrary();
  } catch (error) {
    console.error(`[${MODULE_ID}] failed to migrate party data`, error);
  }

  seedMacroPack();
});
