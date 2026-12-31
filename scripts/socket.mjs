import { MODULE_ID, SOCKET } from "./constants.mjs";

const pending = new Map();
const handlers = new Map();
const refreshListeners = new Set();

/** Регистрирует узкое действие, которое ведущий готов выполнить по запросу. */
export function registerGMHandler(action, handler) {
  handlers.set(action, handler);
}

export function onPartyRefresh(listener) {
  refreshListeners.add(listener);
  return () => refreshListeners.delete(listener);
}

/** Сообщает клиентам, что секретные данные партии изменились. */
export function broadcastPartyRefresh(partyId) {
  if (!partyId) return;
  game.socket.emit(SOCKET, {
    module: MODULE_ID,
    type: "refresh",
    partyId
  });
}

export async function executeGMLocal(action, payload = {}, senderId = game.userId) {
  const handler = handlers.get(action);
  if (!handler) throw new Error(`Неизвестное действие: ${action}`);
  const sender = game.users?.get?.(senderId) ?? null;
  if (!sender) throw new Error(game.i18n.localize("PCS.Warning.NoPermission"));
  return handler(payload ?? {}, { sender, senderId });
}

function onMessage(message) {
  if (message?.module !== MODULE_ID) return;

  if (message.type === "response") {
    if (message.userId !== game.userId) return;
    const promise = pending.get(message.requestId);
    if (!promise) return;
    pending.delete(message.requestId);
    clearTimeout(promise.timeout);
    if (message.error) promise.reject(new Error(message.error));
    else promise.resolve(message.result);
    return;
  }

  if (message.type === "refresh") {
    if (!message.partyId) return;
    for (const listener of refreshListeners) {
      try {
        listener(message.partyId);
      } catch (error) {
        console.error(`${MODULE_ID} | ошибка обновления окна`, error);
      }
    }
    return;
  }

  if (message.type !== "request") return;
  if (game.users.activeGM !== game.user) return;

  const respond = (payload) =>
    game.socket.emit(SOCKET, {
      module: MODULE_ID,
      type: "response",
      requestId: message.requestId,
      userId: message.userId,
      ...payload
    });

  if (!handlers.has(message.action)) {
    respond({ error: `Неизвестное действие: ${message.action}` });
    return;
  }

  executeGMLocal(message.action, message.payload, message.userId)
    .then((result) => respond({ result }))
    .catch((error) => {
      console.error(`${MODULE_ID} | обработка запроса не удалась`, error);
      respond({ error: error?.message ?? String(error) });
    });
}

/** Просит активного ведущего выполнить действие от нашего имени. */
export function requestGM(action, payload = {}) {
  const activeGM = game.users.activeGM;
  const canRunLocally =
    game.user.isGM && (!activeGM || activeGM.id === game.userId);
  if (canRunLocally) return executeGMLocal(action, payload, game.userId);

  if (!activeGM) {
    return Promise.reject(new Error(game.i18n.localize("PCS.Warning.NoActiveGM")));
  }

  const requestId = foundry.utils.randomID();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error("Ведущий не ответил вовремя"));
    }, 20_000);

    pending.set(requestId, { resolve, reject, timeout });
    game.socket.emit(SOCKET, {
      module: MODULE_ID,
      type: "request",
      requestId,
      userId: game.userId,
      action,
      payload
    });
  });
}

export function registerSocket() {
  game.socket.on(SOCKET, onMessage);
}
