import { MODULE_PATH } from "./constants.mjs";

/** Рендерит шаблон карточки чата из templates/chat. */
export function renderChatTemplate(template, data) {
  return foundry.applications.handlebars.renderTemplate(
    `${MODULE_PATH}/templates/chat/${template}.hbs`,
    data
  );
}

export function gmWhisperIds() {
  return ChatMessage.getWhisperRecipients("GM").map((user) => user.id);
}

/** Создаёт карточку чата; при необходимости — только для ведущих. */
export async function createChatCard({
  template,
  data,
  actor = null,
  whisperGM = false,
  whisper = null,
  flags = undefined
}) {
  const content = await renderChatTemplate(template, data);
  const message = {
    content
  };
  if (actor) message.speaker = ChatMessage.getSpeaker({ actor });
  if (flags) message.flags = flags;
  const recipients = whisper ?? (whisperGM ? gmWhisperIds() : null);
  if (recipients?.length) message.whisper = recipients;
  return ChatMessage.create(message);
}
