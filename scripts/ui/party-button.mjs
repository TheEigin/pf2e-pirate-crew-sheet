import { SETTINGS } from "../constants.mjs";
import { openShipManager } from "../apps/ship-manager.mjs";
import { promptAwardInfamy, promptAwardPlunder } from "../activities.mjs";
import { readCrew, totalPlunder } from "../crew.mjs";
import { setting } from "../settings.mjs";

const BUTTON_CLASS = "sns-ship-button";
const CONTROL_ACTION = "snsOpenShip";

function enabled() {
  return setting(SETTINGS.shipManagement);
}

function sheetActor(app) {
  const doc = app?.actor ?? app?.document ?? null;
  return doc?.type === "party" || doc?.isOfType?.("party") ? doc : null;
}

function headerControl(actor) {
  return {
    action: CONTROL_ACTION,
    class: BUTTON_CLASS,
    icon: "fa-solid fa-skull-crossbones",
    label: "PCS.ShipManager.Short",
    onClick: () => openShipManager(actor)
  };
}

function v1HeaderButton(actor) {
  return {
    label: "PCS.ShipManager.Short",
    class: BUTTON_CLASS,
    icon: "fa-solid fa-skull-crossbones",
    onclick: () => openShipManager(actor)
  };
}

function injectDirectoryButton(html) {
  if (!enabled() || !(html instanceof HTMLElement)) return;

  const headers = html.querySelectorAll(
    "li[data-party] > header, li[data-party] > .folder-header, li[data-party] header.folder-header"
  );

  for (const header of headers) {
    if (header.querySelector(`.${BUTTON_CLASS}`)) continue;

    const partyId = header.closest("[data-party]")?.dataset.entryId ?? header.closest("[data-entry-id]")?.dataset.entryId;
    const party = game.actors.get(partyId);
    if (!party?.testUserPermission(game.user, "OBSERVER")) continue;

    const button = document.createElement("button");
    button.type = "button";
    button.className = `inline-control icon fa-solid fa-skull-crossbones ${BUTTON_CLASS}`;
    button.dataset.tooltip = game.i18n.localize("PCS.ShipManager.Open");
    button.setAttribute("aria-label", game.i18n.localize("PCS.ShipManager.Open"));
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openShipManager(party);
    });

    const sheetBtn =
      header.querySelector("[data-action='openPartySheet']") ??
      header.querySelector("[data-action='open-sheet']");
    if (sheetBtn) sheetBtn.after(button);
    else {
      const name = header.querySelector(".folder-name");
      if (name) name.after(button);
      else header.append(button);
    }
  }
}

function injectSheetSummary(app, html) {
  if (!enabled()) return;
  const actor = sheetActor(app);
  if (!actor) return;

  const root = html instanceof HTMLElement ? html : html?.[0] ?? app?.element;
  if (!(root instanceof HTMLElement) || root.querySelector(".sns-crew-summary")) return;

  const details =
    root.querySelector("form > header .details") ??
    root.querySelector("header .details") ??
    root.querySelector(".sheet-header .details") ??
    root.querySelector(".actor-header .details");
  if (!details) return;

  const crew = readCrew(actor);
  const plunder = totalPlunder(crew);

  const summary = document.createElement("div");
  summary.className = "sns-crew-summary";

  const open = document.createElement("a");
  open.dataset.tooltip = game.i18n.localize("PCS.ShipManager.Open");
  open.innerHTML = `
      <span><i class="fa-solid fa-skull"></i> ${Number(crew.infamy) || 0}</span>
      <span><i class="fa-solid fa-hand-fist"></i> ${Number(crew.disrepute) || 0}</span>
      <span><i class="fa-solid fa-sack-dollar"></i> ${plunder}</span>`;
  open.addEventListener("click", () => openShipManager(actor));
  summary.append(open);

  if (game.user.isGM) {
    const infamyBtn = document.createElement("a");
    infamyBtn.className = "sns-award-mini";
    infamyBtn.dataset.tooltip = game.i18n.localize("PCS.Award.Daring.Title");
    infamyBtn.innerHTML = `<i class="fa-solid fa-plus"></i>`;
    infamyBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      promptAwardInfamy(actor);
    });

    const plunderBtn = document.createElement("a");
    plunderBtn.className = "sns-award-mini";
    plunderBtn.dataset.tooltip = game.i18n.localize("PCS.Award.Plunder.Title");
    plunderBtn.innerHTML = `<i class="fa-solid fa-boxes-stacked"></i>`;
    plunderBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      promptAwardPlunder(actor);
    });

    summary.append(infamyBtn, plunderBtn);
  }

  details.append(summary);
}

function addHeaderControl(app, controls) {
  if (!enabled() || !Array.isArray(controls)) return;
  const actor = sheetActor(app);
  if (!actor?.testUserPermission(game.user, "OBSERVER")) return;
  if (controls.some((c) => c.action === CONTROL_ACTION || c.class === BUTTON_CLASS)) return;
  controls.unshift(headerControl(actor));
}

function addV1HeaderButton(app, buttons) {
  if (!enabled() || !Array.isArray(buttons)) return;
  const actor = sheetActor(app);
  if (!actor?.testUserPermission(game.user, "OBSERVER")) return;
  if (buttons.some((b) => b.class === BUTTON_CLASS)) return;
  buttons.unshift(v1HeaderButton(actor));
}

function addContextOption(options) {
  if (!enabled() || !Array.isArray(options)) return;
  if (options.some((o) => o.name === "PCS.ShipManager.Open")) return;
  options.unshift({
    name: "PCS.ShipManager.Open",
    icon: `<i class="fa-solid fa-skull-crossbones"></i>`,
    condition: (el) => {
      const li = el instanceof HTMLElement ? el : el?.[0];
      const id = li?.dataset?.entryId ?? li?.dataset?.documentId ?? li?.closest?.("[data-entry-id]")?.dataset.entryId;
      const actor = game.actors.get(id);
      return actor?.type === "party" && actor.testUserPermission(game.user, "OBSERVER");
    },
    callback: (el) => {
      const li = el instanceof HTMLElement ? el : el?.[0];
      const id = li?.dataset?.entryId ?? li?.dataset?.documentId ?? li?.closest?.("[data-entry-id]")?.dataset.entryId;
      openShipManager(game.actors.get(id));
    }
  });
}

export function registerPartyButton() {
  const onRenderDirectory = (app, element) => {
    const html = element instanceof HTMLElement ? element : element?.[0] ?? app?.element;
    if (html instanceof HTMLElement) injectDirectoryButton(html);
  };

  Hooks.on("renderActorDirectory", onRenderDirectory);
  Hooks.on("renderActorDirectoryPF2e", onRenderDirectory);

  Hooks.on("getHeaderControlsApplicationV2", addHeaderControl);
  Hooks.on("getHeaderControlsActorSheetV2", addHeaderControl);

  Hooks.on("getApplicationV1HeaderButtons", addV1HeaderButton);
  Hooks.on("getActorSheetHeaderButtons", addV1HeaderButton);

  Hooks.on("getActorContextOptions", (_app, options) => addContextOption(options));

  Hooks.on("renderPartySheetPF2e", injectSheetSummary);
  Hooks.on("renderActorSheetV2", injectSheetSummary);
  Hooks.on("renderApplicationV2", (app, element) => {
    if (sheetActor(app)) injectSheetSummary(app, element);
  });
}
