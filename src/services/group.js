import { createCapabilityEngine } from './capabilities.js';
import { findGroupParticipant, participantMatchesAny } from './group-target.js';
import { preserveMultilineText } from '../utils/text.js';

export function createGroupService() {
  const capabilities = createCapabilityEngine();

  async function metadata(context) {
    const ctx = getGroupContext(context);
    return ctx.socket.groupMetadata(ctx.chatId);
  }

  async function add(context, targets) {
    const ctx = getGroupContext(context);
    return capabilities.add(ctx, targets);
  }

  async function kick(context, targets) {
    const ctx = getGroupContext(context);
    return capabilities.kick(ctx, targets);
  }

  async function inviteLink(context) {
    const ctx = getGroupContext(context);
    const code = await ctx.socket.groupInviteCode(ctx.chatId);
    if (!code) throw new Error('Link group tidak tersedia saat ini.');
    return `https://chat.whatsapp.com/${code}`;
  }

  async function tagAll(context, text = '') {
    const ctx = getGroupContext(context);
    const group = await metadata(ctx);
    const participantJids = (group?.participants ?? []).map((item) => item.id ?? item.lid ?? item.pn).filter(Boolean);
    const participants = [...new Set(participantJids)];
    if (!participants.length) throw new Error('Tidak ada anggota group yang bisa di-mention.');
    const intro = preserveMultilineText(text).trim();
    const introLines = intro ? intro.split('\n').map((line) => `│ ${line}`) : [];
    const lines = [
      '╭───〔 *TAGALL* 〕───',
      ...(introLines.length ? [...introLines, '│'] : []),
      ...participants.map((jid) => `│ @${String(jid).split('@')[0]}`),
      '╰───────────────',
    ];
    const body = lines.join('\n');
    await ctx.socket.sendMessage(ctx.chatId, { text: body, mentions: participants });
  }

  async function hideTag(context, text = '') {
    const ctx = getGroupContext(context);
    const group = await metadata(ctx);
    const participants = (group?.participants ?? []).map((item) => item.id).filter(Boolean);
    if (!participants.length) throw new Error('Tidak ada anggota group yang bisa di-mention.');
    const body = preserveMultilineText(text).trim() || '\u200e';
    await ctx.socket.sendMessage(ctx.chatId, { text: body, mentions: [...new Set(participants)] });
  }

  return Object.freeze({ metadata, add, kick, inviteLink, tagAll, hideTag });
}

function getGroupContext(context) {
  if (!context?.isGroup || !context?.chatId?.endsWith('@g.us')) {
    throw new Error('Fitur ini hanya tersedia di dalam group WhatsApp.');
  }
  return context;
}
