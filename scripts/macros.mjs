import { MODULE_ID } from "./constants.mjs";

const locz = (key) => game.i18n.localize(`PCS.${key}`);
const FOLDER_NAME = "Pirate Crew Sheet";

function macroCommand(body) {
  return `const api = game.modules.get("${MODULE_ID}")?.api ?? globalThis.PirateCrewSheet;
if (!api) return ui.notifications.error(game.i18n.localize("PCS.Warning.NoModule"));
${body}`;
}

/** Macros the module places in the world. */
export function macroDefinitions() {
  return [
    {
      key: "rollInjury",
      name: locz("Macro.Injury.Name"),
      img: "icons/skills/wounds/injury-triple-slash-bleed.webp",
      command: macroCommand("await api.injury.prompt();")
    },
    {
      key: "awardInfamy",
      name: locz("Macro.AwardInfamy.Name"),
      img: "icons/sundries/flags/banner-flag-pirate.webp",
      command: macroCommand("await api.infamy.award();")
    },
    {
      key: "awardPlunder",
      name: locz("Macro.AwardPlunder.Name"),
      img: "icons/commodities/currency/coins-assorted-mix-copper.webp",
      command: macroCommand("await api.plunder.award();")
    },
    {
      key: "openShip",
      name: locz("Macro.Ship.Name"),
      img: "icons/environment/settlement/ship.webp",
      command: macroCommand("api.openShipManager();")
    }
  ];
}

async function ensureMacroFolder() {
  const marked = game.folders.find((f) => f.type === "Macro" && f.getFlag(MODULE_ID, "folder"));
  if (marked) return marked;

  const named = game.folders.find((f) => f.type === "Macro" && f.name === FOLDER_NAME);
  if (named) {
    await named.setFlag(MODULE_ID, "folder", true);
    return named;
  }

  return Folder.create({
    name: FOLDER_NAME,
    type: "Macro",
    color: "#5b2333",
    sorting: "m",
    flags: { [MODULE_ID]: { folder: true } }
  });
}

function toMacroData(macro, folderId = null) {
  return {
    name: macro.name,
    type: "script",
    scope: "global",
    command: macro.command,
    img: macro.img,
    folder: folderId,
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER },
    flags: { [MODULE_ID]: { key: macro.key } }
  };
}

async function seedWorldMacros() {
  const folder = await ensureMacroFolder();
  const definitions = macroDefinitions();
  const existing = game.macros.filter((doc) => doc.getFlag(MODULE_ID, "key"));
  const have = new Map(existing.map((doc) => [doc.getFlag(MODULE_ID, "key"), doc]));

  const missing = definitions.filter((macro) => !have.has(macro.key));
  if (missing.length) {
    const created = await Macro.createDocuments(missing.map((macro) => toMacroData(macro, folder.id)));
    ui.notifications.info(
      game.i18n.format("PCS.Macro.Created", { count: created.length, folder: folder.name })
    );
  }

  const rename = definitions.filter((macro) => {
    const doc = have.get(macro.key);
    return doc && doc.name !== macro.name;
  });
  for (const macro of rename) {
    await have.get(macro.key).update({ name: macro.name, command: macro.command });
  }

  return game.macros.filter((doc) => doc.getFlag(MODULE_ID, "key"));
}

/** Creates the crew-sheet macros in a world folder. */
export async function seedMacroPack() {
  if (!game.user.isGM) return;
  try {
    await seedWorldMacros();
  } catch (error) {
    console.warn(`${MODULE_ID} | could not create macros`, error);
    ui.notifications.error(game.i18n.localize("PCS.Macro.Failed"));
  }
}
