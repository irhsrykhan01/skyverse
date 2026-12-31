import { createCanvas, loadImage } from 'canvas';
import { normalizeMessageContent } from '@whiskeysockets/baileys';
import { withTimeout } from '../../utils/with-timeout.js';
import { exploreProviders } from '../../services/explore-providers.js';
import { mediaJobLimiter } from '../../services/media-job-limiter.js';

const CANVAS_SIZE = 512;
const MAX_TEXT_LENGTH = 250;

function quotedText(message) {
  const normalized = normalizeMessageContent(message?.message ?? message) ?? message?.message ?? message;
  const candidates = [
    normalized?.conversation,
    normalized?.extendedTextMessage?.text,
    normalized?.imageMessage?.caption,
    normalized?.videoMessage?.caption,
    normalized?.documentMessage?.caption,
  ];
  if (normalized?.extendedTextMessage?.contextInfo?.quotedMessage) {
    const quote = normalizeMessageContent(normalized.extendedTextMessage.contextInfo.quotedMessage)
      ?? normalized.extendedTextMessage.contextInfo.quotedMessage;
    return String(quote?.conversation ?? quote?.extendedTextMessage?.text
      ?? quote?.imageMessage?.caption ?? quote?.videoMessage?.caption
      ?? quote?.documentMessage?.caption ?? '').trim();
  }
  for (const content of Object.values(normalized ?? {})) {
    const context = content?.contextInfo;
    if (!context?.quotedMessage) continue;
    const quote = normalizeMessageContent(context.quotedMessage) ?? context.quotedMessage;
    return String(quote?.conversation ?? quote?.extendedTextMessage?.text
      ?? quote?.imageMessage?.caption ?? quote?.videoMessage?.caption
      ?? quote?.documentMessage?.caption ?? '').trim();
  }
  return String(candidates.find((value) => typeof value === 'string' && value.trim()) ?? '').trim();
}

export function resolveInput(rawArgs, message) {
  const raw = String(rawArgs ?? '').trim();
  const tokens = raw.split(/\s+/u).filter(Boolean);
  const first = (tokens[0] ?? '').toLowerCase();
  const themeAliases = new Map([
    ['gelap', 'dark'], ['hitam', 'dark'], ['dark', 'dark'],
    ['terang', 'light'], ['putih', 'light'], ['light', 'light'],
  ]);
  const quoted = quotedText(message);
  if (themeAliases.has(first)) {
    const text = tokens.slice(1).join(' ') || quoted;
    return { text, theme: themeAliases.get(first) };
  }
  return { text: raw || quoted, theme: 'dark' };
}

function wrapCanvasText(context, value, maxWidth) {
  const words = String(value).replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let line = '';
  for (const word of words) {
    let remaining = word;
    while (remaining && context.measureText(remaining).width > maxWidth) {
      let chunk = '';
      let consumed = 0;
      for (const character of Array.from(remaining)) {
        if (chunk && context.measureText(chunk + character).width > maxWidth) break;
        chunk += character;
        consumed += character.length;
      }
      if (line) { lines.push(line); line = ''; }
      lines.push(chunk);
      remaining = remaining.slice(consumed);
    }
    if (remaining) {
      const candidate = line ? line + ' ' + remaining : remaining;
      if (line && context.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = remaining;
      } else line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function initials(name) {
  const parts = String(name || 'User').trim().split(/\s+/u).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts.at(-1)[0] : parts[0].slice(0, 2)).toUpperCase();
}

async function fetchAvatar(ctx) {
  const target = ctx.senderPhoneJid || (ctx.senderNumber ? ctx.senderNumber + '@s.whatsapp.net' : null);
  if (!target || !/^[1-9]\d{7,14}@s\.whatsapp\.net$/.test(target)) return null;
  try {
    const pictureUrl = await withTimeout(
      Promise.resolve().then(() => ctx.socket.profilePictureUrl(target, 'image')),
      2500,
      { message: 'Profile picture lookup timed out.' },
    );
    if (!pictureUrl) return null;
    const image = await exploreProviders.requestBuffer('qc-avatar', pictureUrl, {
      expectedContentType: 'image/', maxBytes: 1_000_000,
      timeoutMs: 3000, retries: 0,
    });
    return image.data;
  } catch (error) {
    console.warn('[SkyVerse .qc] Avatar unavailable; using initials:', error?.message ?? error);
    return null;
  }
}

export function resolveQuoteSenderName(ctx) {
  const displayName = [
    ctx.user?.push_name,
    ctx.message?.pushName,
    ctx.senderPhoneJid?.split('@')[0] ? '+' + ctx.senderPhoneJid.split('@')[0] : null,
    ctx.senderNumber ? '+' + ctx.senderNumber : null,
  ].map((value) => String(value ?? '').replace(/@lid/gi, '').trim())
    .find(Boolean);
  return String(displayName ?? 'Pengguna').slice(0, 40);
}

export async function renderQuoteCard({ text, name, avatarBuffer = null, theme = 'dark' }) {
  const canvas = createCanvas(CANVAS_SIZE, CANVAS_SIZE);
  const ctx = canvas.getContext('2d');
  const dark = theme === 'dark';
  const bubble = dark ? '#202c3a' : '#ffffff';
  const foreground = dark ? '#f9fafb' : '#111827';
  const muted = dark ? '#aab7c4' : '#64748b';

  ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
  ctx.fillStyle = bubble;
  ctx.beginPath();
  ctx.moveTo(60, 52);
  ctx.lineTo(452, 52);
  ctx.quadraticCurveTo(480, 52, 480, 80);
  ctx.lineTo(480, 432);
  ctx.quadraticCurveTo(480, 460, 452, 460);
  ctx.lineTo(60, 460);
  ctx.quadraticCurveTo(32, 460, 32, 432);
  ctx.lineTo(32, 80);
  ctx.quadraticCurveTo(32, 52, 60, 52);
  ctx.closePath();
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(92, 126, 34, 0, Math.PI * 2);
  ctx.clip();
  if (avatarBuffer) {
    try {
      const avatar = await loadImage(avatarBuffer);
      ctx.drawImage(avatar, 58, 92, 68, 68);
    } catch (error) {
      console.warn('[SkyVerse .qc] Avatar decode failed; using initials:', error?.message ?? error);
      ctx.fillStyle = '#64748b';
      ctx.fillRect(58, 92, 68, 68);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 28px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initials(name), 92, 126);
    }
  } else {
    ctx.fillStyle = '#64748b';
    ctx.fillRect(58, 92, 68, 68);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials(name), 92, 126);
  }
  ctx.restore();

  ctx.fillStyle = foreground;
  ctx.font = 'bold 24px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(name || 'Pengguna').slice(0, 32), 142, 126);
  ctx.fillStyle = muted;
  ctx.font = '16px sans-serif';
  ctx.fillText('WhatsApp', 142, 154);

  ctx.fillStyle = foreground;
  ctx.textBaseline = 'top';
  let fontSize = 22;
  let lines;
  do {
    ctx.font = fontSize + 'px sans-serif';
    lines = wrapCanvasText(ctx, text, 376);
    if (lines.length <= 8) break;
    fontSize -= 2;
  } while (fontSize >= 16);
  if (lines.length > 8) throw new Error('Teks terlalu panjang untuk layout stiker. Ringkas teks hingga maksimal 250 karakter.');
  const lineHeight = fontSize + 12;
  const startY = 210 + Math.max(0, (210 - lines.length * lineHeight) / 2);
  lines.forEach((line, index) => ctx.fillText(line, 68, startY + index * lineHeight));
  return canvas.toBuffer('image/png');
}

export const command = {
  name: 'qc',
  description: 'Membuat stiker quote chat secara lokal.',
  category: 'sticker',
  usage: 'qc [gelap|terang] <teks> atau reply pesan',
  examples: ['qc gelap Halo semua', 'qc terang Pesan penting'],
  permission: 'user',
  minArgs: 0,
  maxArgs: null,
  cooldown: 5000,
  async execute(ctx) {
    const input = resolveInput(ctx.parsed.rawArgs, ctx.message);
    const text = String(input.text ?? '').trim();
    if (!text || text.length > MAX_TEXT_LENGTH) {
      throw new Error('Teks QC wajib diisi dan maksimal 250 karakter. Contoh: .qc gelap Halo semua (atau reply pesan).');
    }
    await mediaJobLimiter.run(async () => {
      const name = resolveQuoteSenderName(ctx);
      const avatar = await fetchAvatar(ctx);
      const png = await renderQuoteCard({ text, name, avatarBuffer: avatar, theme: input.theme });
      const sticker = await ctx.media.toSticker(png);
      await ctx.media.send(sticker, 'sticker');
    });
  },
};
