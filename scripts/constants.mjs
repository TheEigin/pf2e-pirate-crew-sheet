export const MODULE_ID = "pf2e-pirate-crew-sheet";
export const MODULE_PATH = `modules/${MODULE_ID}`;

export const SOCKET = `module.${MODULE_ID}`;

/** Party actor flag that stores the public crew ledger. */
export const CREW_FLAG = "crew";

export const SETTINGS = {
  shipManagement: "shipManagement",
  injuryVariant: "injuryVariant",
  injuryAutomation: "injuryAutomation",
  plunderValue: "plunderValue",
  crewShare: "crewShare",
  playerEdit: "playerEdit",
  infamyCapMultiplier: "infamyCapMultiplier",
  portLibrary: "portLibrary",
  portCatalog: "portCatalog",
  impositionCatalog: "impositionCatalog",
  impositionGroups: "impositionGroups",
  customImpositions: "customImpositions",
  sheetBackground: "sheetBackground",
  crewSecrets: "crewSecrets"
};

/** PF2e level DCs from GM Core. Index = level + 1. */
const LEVEL_DCS = [
  13, 14, 15, 16, 18, 19, 20, 22, 23, 24, 26, 27, 28, 30, 31, 32, 34, 35, 36,
  38, 39, 40, 42, 44, 46, 48, 50
];

export const DC_ADJUSTMENTS = {
  incrediblyEasy: -10,
  veryEasy: -5,
  easy: -2,
  normal: 0,
  hard: 2,
  veryHard: 5,
  incrediblyHard: 10
};

/** DC for a given level, with a difficulty adjustment. */
export function levelDC(level, adjustment = "normal") {
  const clamped = Math.clamp(Math.round(Number(level) || 0), -1, 25);
  return LEVEL_DCS[clamped + 1] + (DC_ADJUSTMENTS[adjustment] ?? 0);
}

export const DEGREE = {
  criticalFailure: 0,
  failure: 1,
  success: 2,
  criticalSuccess: 3
};

export const DEGREE_KEYS = [
  "criticalFailure",
  "failure",
  "success",
  "criticalSuccess"
];
