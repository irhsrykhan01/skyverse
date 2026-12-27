import { normalizeMessageContent } from '@whiskeysockets/baileys';
import { normalizeLineEndings } from '../utils/text.js';

function getInteractiveResponseId(content) {
  if (!content) return '';

  const response = content.interactiveResponseMessage;
  if (response) {
    const nativeFlow = response.nativeFlowResponseMessage
      ?? response.message?.nativeFlowResponseMessage
      ?? null;
    let params = {};
    try {
      const raw = nativeFlow?.paramsJson ?? response.paramsJson ?? '{}';
      params = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw ?? {});
    } catch {
      params = {};
    }

    const id = params.id
      ?? params.selectedId
      ?? params.buttonId
      ?? params.quick_reply_id
      ?? params.single_select_reply?.selected_row_id
      ?? params.native_flow_response?.id
      ?? nativeFlow?.id
      ?? '';
    if (id) return String(id).trim();
  }

  // Compatibility with the alternate interactive reply payloads emitted by
  // some WhatsApp clients / Baileys versions.
  return String(
    content.buttonsResponseMessage?.selectedButtonId
      ?? content.templateButtonReplyMessage?.selectedId
      ?? content.listResponseMessage?.singleSelectReply?.selectedRowId
      ?? '',
  ).trim();
}

function getTextFromContent(content) {
  if (!content) return '';

  const interactiveId = getInteractiveResponseId(content);
  if (interactiveId) return interactiveId;

  if (typeof content.conversation === 'string') return content.conversation;
  if (typeof content.extendedTextMessage?.text === 'string') return content.extendedTextMessage.text;
  if (typeof content.imageMessage?.caption === 'string') return content.imageMessage.caption;
  if (typeof content.videoMessage?.caption === 'string') return content.videoMessage.caption;
  if (typeof content.documentMessage?.caption === 'string') return content.documentMessage.caption;
  if (typeof content.documentWithCaptionMessage?.message?.documentMessage?.caption === 'string') {
    return content.documentWithCaptionMessage.message.documentMessage.caption;
  }
  return '';
}

function getTextContent(message) {
  const content = normalizeMessageContent(message?.message);
  return normalizeLineEndings(getTextFromContent(content));
}

function getQuotedContent(message) {
  const content = normalizeMessageContent(message?.message);
  const contextInfo = content?.extendedTextMessage?.contextInfo
    ?? content?.imageMessage?.contextInfo
    ?? content?.videoMessage?.contextInfo
    ?? content?.documentMessage?.contextInfo
    ?? content?.stickerMessage?.contextInfo
    ?? null;
  return normalizeMessageContent(contextInfo?.quotedMessage ?? null);
}

/**
 * Return the text/caption of the quoted message without flattening line breaks.
 */
export function getQuotedMessageText(message) {
  return normalizeLineEndings(getTextFromContent(getQuotedContent(message)));
}

export function parseIncomingMessage(message, prefix) {
  const configuredPrefix = String(prefix ?? '.');
  const rawText = getTextContent(message);
  const commandText = rawText.trimStart();
  if (!commandText) return null;

  const categoryMatch = commandText.trim().match(/^!(.+?)\s+Menu!$/i);
  if (categoryMatch) {
    const category = categoryMatch[1].trim().toLowerCase();
    return Object.freeze({
      raw: rawText,
      rawText,
      rawArgs: category,
      name: 'categorymenu',
      args: [category],
      argumentText: category,
      quotedText: getQuotedMessageText(message),
    });
  }

  if (!commandText.startsWith(configuredPrefix)) return null;

  const body = commandText.slice(configuredPrefix.length);
  if (!body) return null;

  const separatorIndex = body.search(/\s/);
  const name = (separatorIndex === -1 ? body : body.slice(0, separatorIndex)).trim();
  if (!name) return null;

  // Consume exactly the first separator character. Any following spaces,
  // indentation, blank lines, and line breaks remain available in rawArgs.
  const rawArgs = separatorIndex === -1 ? '' : body.slice(separatorIndex + 1);
  const args = rawArgs.trim() ? rawArgs.trim().split(/\s+/) : [];

  return Object.freeze({
    raw: rawText,
    rawText,
    rawArgs,
    name: name.toLowerCase(),
    args,
    // Keep the legacy normalized field for callers that depend on its old shape.
    argumentText: args.join(' '),
    quotedText: getQuotedMessageText(message),
  });
}

export function getMessageText(message) {
  return getTextContent(message).trim();
}
