import { MODULE_ID, SETTINGS } from "./constants.mjs";

/** Module setting value. */
export function setting(key) {
  return game.settings.get(MODULE_ID, key);
}

export function registerSettings() {
  const register = (key, data) =>
    game.settings.register(MODULE_ID, key, {
      name: `PCS.Settings.${key}.Name`,
      hint: `PCS.Settings.${key}.Hint`,
      scope: "world",
      config: true,
      ...data
    });

  register(SETTINGS.shipManagement, {
    type: Boolean,
    default: true,
    requiresReload: false,
    onChange: () => {
      ui.actors?.render();
      for (const app of Object.values(ui.windows ?? {})) {
        if (app?.actor?.type === "party") app.render(false);
      }
      for (const app of foundry.applications.instances.values()) {
        if (app?.document?.type === "party") app.render(false);
      }
    }
  });

  register(SETTINGS.playerEdit, {
    type: Boolean,
    default: true
  });

  register(SETTINGS.plunderValue, {
    type: Number,
    default: 100,
    range: { min: 10, max: 1000, step: 10 }
  });

  register(SETTINGS.crewShare, {
    type: Boolean,
    default: true
  });

  register(SETTINGS.infamyCapMultiplier, {
    type: Number,
    default: 4,
    range: { min: 0, max: 20, step: 1 }
  });

  register(SETTINGS.injuryVariant, {
    type: String,
    default: "manual",
    choices: {
      off: "PCS.Settings.injuryVariant.Choices.off",
      manual: "PCS.Settings.injuryVariant.Choices.manual",
      auto: "PCS.Settings.injuryVariant.Choices.auto"
    }
  });

  register(SETTINGS.injuryAutomation, {
    type: Boolean,
    default: true
  });

  register(SETTINGS.sheetBackground, {
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, SETTINGS.portLibrary, {
    scope: "world",
    config: false,
    type: String,
    default: "[]"
  });

  const rerenderShip = () => {
    for (const app of foundry.applications.instances.values()) {
      if (String(app?.id ?? "").startsWith("sns-ship-manager-")) app.render(false);
    }
  };

  game.settings.register(MODULE_ID, SETTINGS.portCatalog, {
    scope: "world",
    config: false,
    type: String,
    default: "{}",
    onChange: rerenderShip
  });

  game.settings.register(MODULE_ID, SETTINGS.impositionGroups, {
    scope: "world",
    config: false,
    type: String,
    default: "",
    onChange: rerenderShip
  });

  game.settings.register(MODULE_ID, SETTINGS.impositionCatalog, {
    scope: "world",
    config: false,
    type: String,
    default: "",
    onChange: rerenderShip
  });

  game.settings.register(MODULE_ID, SETTINGS.customImpositions, {
    scope: "world",
    config: false,
    type: String,
    default: "[]"
  });

  game.settings.register(MODULE_ID, SETTINGS.crewSecrets, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: rerenderShip
  });
}
