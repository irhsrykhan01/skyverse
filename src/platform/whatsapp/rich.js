import { randomUUID } from 'node:crypto';
import { generateWAMessageFromContent, proto } from '@whiskeysockets/baileys';

const MAX_HTML_PAYLOAD = 64 * 1024;
const EXTERNAL_RESOURCE = /(?:https?:)?\\/\\/|(?:src|href)\\s*=\\s*["']\\s*(?:https?:|\\/\\/)|@import\\b|url\\s*\\(\\s*["']?\\s*(?:https?:|\\/\\/)|\\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\\s*\\(/i;

function validateStandaloneHtml(html) {
  if (typeof html !== 'string' || html.length < 32 || html.length > MAX_HTML_PAYLOAD) {
    throw new Error('Rich HTML harus berupa dokumen mandiri dengan ukuran maksimal 64 KB.');
  }
  if (!/^\\s*<!doctype html>/i.test(html) || !/<html\\b/i.test(html) || !/<\\/html>\\s*$/i.test(html)) {
    throw new Error('Rich HTML harus berupa dokumen HTML lengkap.');
  }
  if (EXTERNAL_RESOURCE.test(html)) {
    throw new Error('Rich HTML tidak boleh memuat resource eksternal atau koneksi jaringan.');
  }
  if (!/<meta\\b[^>]*http-equiv=["']Content-Security-Policy["']/i.test(html)) {
    throw new Error('Rich HTML wajib memiliki Content Security Policy.');
  }
  return html;
}

function sanitizeRichFragment(html) {
  return String(html)
    .replace(/<script\\b[^>]*>[\\s\\S]*?<\\/script>/gi, '')
    .replace(/<style\\b[^>]*>[\\s\\S]*?<\\/style>/gi, '')
    .replace(/\\son[a-z]+\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+)/gi, '')
    .replace(/javascript\\s*:/gi, '');
}

export function createRichMessage({ htmlPayload = '', text = '', trustedSources = [], actions = [] } = {}) {
  if (typeof htmlPayload !== 'string' || htmlPayload.length > MAX_HTML_PAYLOAD) {
    throw new Error('Rich htmlPayload tidak valid atau terlalu besar.');
  }
  const isStandalone = /^\\s*<!doctype html>/i.test(htmlPayload);
  const safeHtml = isStandalone ? validateStandaloneHtml(htmlPayload) : sanitizeRichFragment(htmlPayload);

  return Object.freeze({
    htmlPayload: safeHtml,
    text: text || htmlToText(safeHtml),
    trustedSources: [...new Set(trustedSources.filter((url) => /^https?:\\/\\//i.test(String(url))))],
    actions: actions.map((action) => Object.freeze({ ...action })),
  });
}

export function htmlToText(html) {
  return String(html)
    .replace(/<script\\b[^>]*>[\\s\\S]*?<\\/script>/gi, '')
    .replace(/<style\\b[^>]*>[\\s\\S]*?<\\/style>/gi, '')
    .replace(/<br\\s*\\/?\\s*>/gi, '\\n')
    .replace(/<\\/(p|div|h1|h2|h3|li|pre)>/gi, '\\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/\\n{3,}/g, '\\n\\n')
    .trim();
}

function getProtoType(name) {
  const type = proto?.[name] ?? proto?.Message?.[name];
  if (!type || typeof type.create !== 'function') {
    throw new Error('Skema WAProto ' + name + ' tidak tersedia pada @whiskeysockets/baileys yang terpasang.');
  }
  return type;
}

function buildUnifiedResponse(htmlPayload, responseId) {
  return {
    __typename: 'GenAIUnifiedResponse',
    response_id: responseId,
    sections: [{
      __typename: 'GenAIUnifiedResponseSection',
      view_model: {
        __typename: 'GenAISingleLayoutViewModel',
        primitive: {
          __typename: 'GenAIaeacdsnwHtmlPrimitive',
          payload: htmlPayload,
          trusted_sources: [],
        },
      },
    }],
  };
}

/**
 * Build the actual WAProto envelope. AIRichResponse* are top-level schema
 * messages in Baileys 7.0.0-rc14; getProtoType also tolerates a generated
 * namespace that exposes them under proto.Message.
 */
export function createRichResponseEnvelope({ htmlPayload, title = '' } = {}) {
  const html = validateStandaloneHtml(htmlPayload);
  const AIRichResponseMessage = getProtoType('AIRichResponseMessage');
  const AIRichResponseSubMessage = getProtoType('AIRichResponseSubMessage');
  const AIRichResponseUnifiedResponse = getProtoType('AIRichResponseUnifiedResponse');
  const ContextInfo = getProtoType('ContextInfo');
  const responseId = randomUUID();

  const submessages = title
    ? [AIRichResponseSubMessage.create({ messageType: 2, messageText: String(title) })]
    : [];
  const richResponseMessage = AIRichResponseMessage.create({
    messageType: 1,
    submessages,
    unifiedResponse: AIRichResponseUnifiedResponse.create({
      data: Buffer.from(JSON.stringify(buildUnifiedResponse(html, responseId)), 'utf8'),
    }),
    contextInfo: ContextInfo.create({
      isForwarded: true,
      forwardingScore: 1,
    }),
  });

  return proto.Message.create({
    messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
    botForwardedMessage: {
      message: proto.Message.create({ richResponseMessage }),
    },
  });
}

/**
 * Prove that the installed protobuf encoder preserves the entire nested
 * Rich Response payload. The returned bytes are diagnostic; relayMessage
 * receives the same verified object and performs its normal wire encoding.
 */
export function encodeRichResponseMessage(message, { htmlPayload, title = '' } = {}) {
  const validationError = proto.Message.verify?.(message);
  if (validationError) {
    throw new Error('Payload Rich Response tidak sesuai skema WAProto: ' + validationError);
  }

  const encoded = proto.Message.encode(message).finish();
  if (!encoded || encoded.length === 0) {
    throw new Error('Encoder WAProto menghasilkan payload Rich Response kosong.');
  }

  let decoded;
  try {
    decoded = proto.Message.decode(encoded);
  } catch (error) {
    throw new Error('Payload Rich Response gagal di-decode ulang: ' + String(error?.message ?? error));
  }

  const rich = decoded?.botForwardedMessage?.message?.richResponseMessage
    ?? decoded?.richResponseMessage;
  if (!rich) throw new Error('Field richResponseMessage hilang setelah protobuf encode/decode.');
  if (Number(rich.messageType) !== 1) throw new Error('AIRichResponseMessage.messageType tidak ter-encode sebagai STANDARD.');
  if (!rich.unifiedResponse?.data || Buffer.from(rich.unifiedResponse.data).length === 0) {
    throw new Error('AIRichResponseUnifiedResponse.data hilang atau kosong setelah encoding.');
  }

  const decodedSubmessages = Array.isArray(rich.submessages) ? rich.submessages : [];
  if (title && !decodedSubmessages.some((item) => Number(item.messageType) === 2 && item.messageText === String(title))) {
    throw new Error('AIRichResponseSubMessage TEXT tidak ter-encode dengan benar.');
  }

  let unified;
  try {
    unified = JSON.parse(Buffer.from(rich.unifiedResponse.data).toString('utf8'));
  } catch (error) {
    throw new Error('AIRichResponseUnifiedResponse.data bukan JSON Unified Response yang valid: ' + String(error?.message ?? error));
  }
  const encodedHtml = unified?.sections?.[0]?.view_model?.primitive?.payload;
  if (typeof encodedHtml !== 'string' || (htmlPayload && encodedHtml !== htmlPayload)) {
    throw new Error('HTML payload tidak utuh setelah protobuf encode/decode.');
  }

  const contextInfo = rich.contextInfo;
  if (contextInfo?.isForwarded !== true || Number(contextInfo?.forwardingScore) !== 1) {
    throw new Error('ContextInfo forwarding metadata hilang setelah protobuf encode/decode.');
  }

  const secondEncoding = proto.Message.encode(decoded).finish();
  if (!secondEncoding?.length) throw new Error('Encode ulang pesan Rich Response menghasilkan payload kosong.');

  return encoded;
}

export async function sendRichMessage(socket, jid, richMessage, { title = '', footer = 'SkyLabs • SkyVerse' } = {}) {
  if (!socket?.user?.id) throw new Error('WhatsApp socket belum siap.');
  if (!jid || !/@(?:g\\.us|s\\.whatsapp\\.net|lid|hosted\\.lid)$/.test(jid)) {
    throw new Error('Tujuan Rich Response harus berupa grup atau chat pribadi WhatsApp.');
  }

  if (richMessage?.trustedSources?.length) throw new Error('Rich WebView SkyVerse tidak mendukung trusted source eksternal.');
  const htmlPayload = validateStandaloneHtml(richMessage?.htmlPayload ?? '');
  const responseTitle = String(title || htmlTitle(htmlPayload) || 'SkyVerse');
  const message = createRichResponseEnvelope({ htmlPayload, title: responseTitle });

  // Validate before and after Baileys message generation: both the WAProto
  // schema and the exact object sent to relayMessage must preserve all fields.
  encodeRichResponseMessage(message, { htmlPayload, title: responseTitle });

  const waMessage = generateWAMessageFromContent(jid, message, {
    userJid: socket.user.id,
  });
  if (!waMessage?.message || !waMessage?.key?.id) {
    throw new Error('Baileys gagal membentuk WebMessageInfo untuk Rich Response.');
  }
  encodeRichResponseMessage(waMessage.message, { htmlPayload, title: responseTitle });

  await socket.relayMessage(jid, waMessage.message, {
    messageId: waMessage.key.id,
  });

  return waMessage.key;
}

function htmlTitle(html) {
  const match = String(html).match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i)
    ?? String(html).match(/<h1[^>]*>([\\s\\S]*?)<\\/h1>/i);
  return match ? htmlToText(match[1]).slice(0, 80) : '';
}
