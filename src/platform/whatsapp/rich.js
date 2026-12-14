import { randomUUID } from 'node:crypto';
import { generateWAMessageFromContent } from '@whiskeysockets/baileys';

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

  if (richMessage?.trustedSources?.length) throw new Error('Rich WebView SkyVerse tidak mendukung trusted source eksternal.');
  const htmlPayload = validateStandaloneHtml(richMessage?.htmlPayload ?? '');
  const responseId = randomUUID();
  const unifiedResponse = {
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
  const contextInfo = { isForwarded: true, forwardingScore: 1 };
  const message = {
    messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
    botForwardedMessage: {
      message: {
        richResponseMessage: {
          messageType: 1,
          submessages: title ? [{ messageType: 2, messageText: title }] : [],
          unifiedResponse: { data: Buffer.from(JSON.stringify(unifiedResponse), 'utf8') },
          contextInfo,
        },
      },
    },
  };

  const waMessage = generateWAMessageFromContent(jid, message, {
    userJid: socket.user.id,
  });
  await socket.relayMessage(jid, waMessage.message, {
    messageId: waMessage.key.id,
  });

  return waMessage.key;
}
