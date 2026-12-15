import { randomUUID } from 'node:crypto';
import { generateWAMessageFromContent, proto } from '@whiskeysockets/baileys';

const MAX_HTML_PAYLOAD = 64 * 1024;
const EXTERNAL_RESOURCE = /(?:https?:)?\/\/|(?:src|href)\s*=\s*["']\s*(?:https?:|\/\/)|@import\b|url\s*\(\s*["']?\s*(?:https?:|\/\/)|\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/i;

function validateStandaloneHtml(html) {
  if (typeof html !== 'string' || html.length < 32 || html.length > MAX_HTML_PAYLOAD) {
    throw new Error('Rich HTML harus berupa dokumen mandiri dengan ukuran maksimal 64 KB.');
  }
  if (!/^\s*<!doctype html>/i.test(html) || !/<html\b/i.test(html) || !/<\/html>\s*$/i.test(html)) {
    throw new Error('Rich HTML harus berupa dokumen HTML lengkap.');
  }
  if (EXTERNAL_RESOURCE.test(html)) {
    throw new Error('Rich HTML tidak boleh memuat resource eksternal atau koneksi jaringan.');
  }
  if (!/<meta\b[^>]*http-equiv=["']Content-Security-Policy["']/i.test(html)) {
    throw new Error('Rich HTML wajib memiliki Content Security Policy.');
  }
  return html;
}

function sanitizeRichFragment(html) {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '');
}

export function createRichMessage({ htmlPayload = '', text = '', trustedSources = [], actions = [] } = {}) {
  if (typeof htmlPayload !== 'string' || htmlPayload.length > MAX_HTML_PAYLOAD) {
    throw new Error('Rich htmlPayload tidak valid atau terlalu besar.');
  }
  const isStandalone = /^\s*<!doctype html>/i.test(htmlPayload);
  const safeHtml = isStandalone ? validateStandaloneHtml(htmlPayload) : sanitizeRichFragment(htmlPayload);

  return Object.freeze({
    htmlPayload: safeHtml,
    text: text || htmlToText(safeHtml),
    trustedSources: [...new Set(trustedSources.filter((url) => /^https?:\/\//i.test(String(url))))],
    actions: actions.map((action) => Object.freeze({ ...action })),
  });
}

export function htmlToText(html) {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(p|div|h1|h2|h3|li|pre)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function requireProtoType(owner, name, label) {
  const type = owner?.[name];
  if (!type || typeof type.create !== 'function' || typeof type.encode !== 'function' || typeof type.decode !== 'function') {
    throw new Error('WAProto ' + label + ' tidak tersedia atau tidak lengkap pada @whiskeysockets/baileys 7.0.0-rc14.');
  }
  return type;
}

function getRichProtoTypes() {
  return {
    Message: requireProtoType(proto, 'Message', 'Message'),
    RichMessage: requireProtoType(proto, 'AIRichResponseMessage', 'AIRichResponseMessage'),
    RichSubMessage: requireProtoType(proto, 'AIRichResponseSubMessage', 'AIRichResponseSubMessage'),
    UnifiedResponse: requireProtoType(proto, 'AIRichResponseUnifiedResponse', 'AIRichResponseUnifiedResponse'),
    ContextInfo: requireProtoType(proto, 'ContextInfo', 'ContextInfo'),
    MessageContextInfo: requireProtoType(proto, 'MessageContextInfo', 'MessageContextInfo'),
    BotMetadata: requireProtoType(proto, 'BotMetadata', 'BotMetadata'),
    FutureProofMessage: requireProtoType(proto.Message, 'FutureProofMessage', 'Message.FutureProofMessage'),
  };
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

function serializeUnifiedResponse(htmlPayload, responseId) {
  const json = JSON.stringify(buildUnifiedResponse(htmlPayload, responseId));
  // WAProto's bytes field accepts a base64 string. protobufjs decodes that
  // string into the exact UTF-8 JSON bytes on the wire.
  return Buffer.from(json, 'utf8').toString('base64');
}

/**
 * WAProto 7.0.0-rc14 declares:
 * Message.richResponseMessage = AIRichResponseMessage (field 97)
 * Message.botForwardedMessage = FutureProofMessage (field 104)
 *
 * WhatsApp's forwarded Rich Response envelope uses botForwardedMessage.message
 * containing a Message whose richResponseMessage field is AIRichResponseMessage.
 */
export function createRichResponseEnvelope({ htmlPayload, title = '' } = {}) {
  const html = validateStandaloneHtml(htmlPayload);
  const types = getRichProtoTypes();
  const responseId = randomUUID();

  const submessages = title
    ? [types.RichSubMessage.create({ messageType: 2, messageText: String(title) })]
    : [];

  const richResponseMessage = types.RichMessage.create({
    messageType: 1,
    submessages,
    unifiedResponse: types.UnifiedResponse.create({
      data: serializeUnifiedResponse(html, responseId),
    }),
    contextInfo: types.ContextInfo.create({
      isForwarded: true,
      forwardingScore: 1,
      // AIRich responses are attributed to WhatsApp's AI bot envelope.
      // Without this nested bot identity, some clients classify the
      // botForwardedMessage as an unsupported message variant.
      forwardedAiBotMessageInfo: {
        botJid: '867051314767696@bot',
      },
    }),
  });

  const innerMessage = types.Message.create({ richResponseMessage });
  const forwardedMessage = types.FutureProofMessage.create({ message: innerMessage });

  const messageContextInfo = types.MessageContextInfo.create({
    deviceListMetadata: {},
    deviceListMetadataVersion: 2,
    botMetadata: types.BotMetadata.create({
      messageDisclaimerText: '',
      botResponseId: randomUUID(),
    }),
  });

  return types.Message.create({
    messageContextInfo,
    botForwardedMessage: forwardedMessage,
  });
}

/**
 * Encode, decode and inspect the actual protobuf wire bytes before relay.
 * This explicitly detects silently dropped nested fields and malformed
 * unifiedResponse data rather than trusting the input JavaScript object.
 */
export function encodeRichResponseMessage(message, { htmlPayload, title = '' } = {}) {
  const types = getRichProtoTypes();
  const validationError = types.Message.verify?.(message);
  if (validationError) {
    throw new Error('Payload Rich Response tidak sesuai skema WAProto: ' + validationError);
  }

  const encoded = types.Message.encode(message).finish();
  if (!encoded || encoded.length === 0) {
    throw new Error('Encoder WAProto menghasilkan payload Rich Response kosong.');
  }

  let decoded;
  try {
    decoded = types.Message.decode(encoded);
  } catch (error) {
    throw new Error('Payload Rich Response gagal di-decode ulang: ' + String(error?.message ?? error));
  }

  const forwarded = decoded?.botForwardedMessage;
  const innerMessage = forwarded?.message;
  const rich = innerMessage?.richResponseMessage;
  if (!forwarded || !innerMessage || !rich) {
    throw new Error('Struktur Message.botForwardedMessage.message.richResponseMessage hilang setelah encoding.');
  }
  if (Number(rich.messageType) !== 1) {
    throw new Error('AIRichResponseMessage.messageType tidak ter-encode sebagai AI_RICH_RESPONSE_TYPE_STANDARD.');
  }

  const data = rich.unifiedResponse?.data;
  if (!data || Buffer.from(data).length === 0) {
    throw new Error('AIRichResponseUnifiedResponse.data hilang atau kosong setelah encoding.');
  }

  const decodedSubmessages = Array.isArray(rich.submessages) ? rich.submessages : [];
  if (title && !decodedSubmessages.some((item) => Number(item.messageType) === 2 && item.messageText === String(title))) {
    throw new Error('AIRichResponseSubMessage TEXT tidak ter-encode dengan benar.');
  }

  let unified;
  try {
    unified = JSON.parse(Buffer.from(data).toString('utf8'));
  } catch (error) {
    throw new Error('AIRichResponseUnifiedResponse.data bukan JSON GenAIUnifiedResponse UTF-8 yang valid: ' + String(error?.message ?? error));
  }

  const section = unified?.sections?.[0];
  const primitive = section?.view_model?.primitive;
  if (
    unified?.__typename !== 'GenAIUnifiedResponse'
    || section?.__typename !== 'GenAIUnifiedResponseSection'
    || section?.view_model?.__typename !== 'GenAISingleLayoutViewModel'
    || primitive?.__typename !== 'GenAIaeacdsnwHtmlPrimitive'
    || typeof primitive.payload !== 'string'
    || (htmlPayload && primitive.payload !== htmlPayload)
    || !Array.isArray(primitive.trusted_sources)
  ) {
    throw new Error('Struktur GenAIUnifiedResponse / HTML primitive tidak lengkap atau HTML berubah setelah encoding.');
  }

  const contextInfo = rich.contextInfo;
  if (
    contextInfo?.isForwarded !== true
    || Number(contextInfo?.forwardingScore) !== 1
    || contextInfo?.forwardedAiBotMessageInfo?.botJid !== '867051314767696@bot'
  ) {
    throw new Error('AIRichResponseMessage.contextInfo forwarding / AI bot metadata hilang setelah encoding.');
  }

  const reencoded = types.Message.encode(decoded).finish();
  if (!reencoded?.length) {
    throw new Error('Encode ulang pesan Rich Response menghasilkan payload kosong.');
  }

  return encoded;
}

function htmlTitle(html) {
  const match = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)
    ?? String(html).match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  return match ? htmlToText(match[1]).slice(0, 80) : '';
}

export async function sendRichMessage(socket, jid, richMessage, { title = '', footer = 'SkyLabs • SkyVerse' } = {}) {
  if (!socket?.user?.id) throw new Error('WhatsApp socket belum siap.');
  if (!jid || !/@(?:g\.us|s\.whatsapp\.net|lid|hosted\.lid)$/.test(jid)) {
    throw new Error('Tujuan Rich Response harus berupa grup atau chat pribadi WhatsApp.');
  }
  if (richMessage?.trustedSources?.length) {
    throw new Error('Rich WebView SkyVerse tidak mendukung trusted source eksternal.');
  }

  const htmlPayload = validateStandaloneHtml(richMessage?.htmlPayload ?? '');
  const responseTitle = String(title || htmlTitle(htmlPayload) || 'SkyVerse');
  const message = createRichResponseEnvelope({ htmlPayload, title: responseTitle });

  // Validate the exact envelope and the generated message object. Never relay
  // when the installed WAProto schema drops any AIRichResponse field.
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
