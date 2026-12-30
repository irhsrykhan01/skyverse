import { createCapabilityEngine } from './capabilities.js';
import { findGroupParticipant, participantMatchesAny } from './group-target.js';
import { preserveMultilineText } from '../utils/text.js';
import { resolveUserDisplay } from '../security/user-display.js';

function getGroupContext(context) {
  if (!context.isGroup) throw new Error('Command ini hanya dapat digunakan di group.');
  return context;
}

function digitsOnly(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function normalizeMention(jid) {
  if (!jid) return null;
  const value = String(jid).trim();
  if (value.includes('@')) return value;
  const digits = digitsOnly(value);
  if (!/^\d{7,15}$/.test(digits)) return null;
  return `${digits}@s.whatsapp.net`;
}

function getMentionedJids(message) {
  const contextInfo = message?.message?.extendedTextMessage?.contextInfo
    ?? message?.message?.imageMessage?.contextInfo
    ?? message?.message?.videoMessage?.contextInfo
    ?? message?.message?.documentMessage?.contextInfo;
  return Array.isArray(contextInfo?.mentionedJid) ? contextInfo.mentionedJid : [];
}

export function resolveGroupTargetJids(participants, rawTargets) {
  const resolved = [];

  for (const raw of Array.isArray(rawTargets) ? rawTargets : []) {
    const value = String(raw ?? '').trim();
    if (!value) continue;

    const direct = normalizeMention(value);
    if (!direct) continue;
    const participant = findGroupParticipant(participants, direct);
    const canonicalJid = participant?.id ?? participant?.lid ?? participant?.pn;
    if (canonicalJid) {
      resolved.push(canonicalJid);
      continue;
    }

    // Adding a new member by phone number is supported, but never infer a
    // participant from matching only the numeric local part of a LID.
    if (direct.endsWith('@s.whatsapp.net')) resolved.push(direct);
  }

  return [...new Set(resolved)];
}

async function resolveTargetJids(context) {
  const metadata = await context.getGroupMetadata();
  const participants = Array.isArray(metadata?.participants) ? metadata.participants : [];
  const mentioned = getMentionedJids(context.message);
  const rawTargets = mentioned.length ? mentioned : context.parsed.args;
  return resolveGroupTargetJids(participants, rawTargets);
}

function describeGroupOperationError(error, action) {
  const message = String(error?.message ?? error ?? '').toLowerCase();
  if (message.includes('not-authorized') || message.includes('forbidden') || message.includes('401')) {
    return 'Bot tidak memiliki izin admin untuk melakukan tindakan ini.';
  }
  if (message.includes('internal-server-error')) {
    return `WhatsApp menolak operasi ${action}. Pastikan bot adalah admin dan target masih merupakan anggota group.`;
  }
  return `Gagal ${action} member: ${error?.message ?? String(error)}`;
}

export function createGroupService() {
  async function metadata(context) {
    const ctx = getGroupContext(context);
    return ctx.getGroupMetadata();
  }

  async function assertBotAdmin(ctx, action) {
    const capability = await ctx.capabilities.requireAdmin(ctx.chatId);
    if (!capability.known) {
      // Do not reject when WhatsApp returned metadata but the bot identity
      // cannot be matched. The operation itself is the final authority.
      return capability.metadata ?? metadata(ctx);
    }
    if (!capability.isAdmin) {
      throw new Error(`Bot harus menjadi admin group untuk ${action}.`);
    }
    return capability.metadata ?? metadata(ctx);
  }

  async function add(context) {
    const ctx = getGroupContext(context);
    await assertBotAdmin(ctx, 'menambahkan member');
    const jids = await resolveTargetJids(ctx);
    if (!jids.length) throw new Error(`Tag nomor valid atau isi nomor setelah ${ctx.config.prefix}add.`);
    try {
      return await ctx.socket.groupParticipantsUpdate(ctx.chatId, jids, 'add');
    } catch (error) {
      throw new Error(describeGroupOperationError(error, 'menambahkan'));
    }
  }

  async function kick(context) {
    const ctx = getGroupContext(context);
    const group = await assertBotAdmin(ctx, 'mengeluarkan member');
    const jids = await resolveTargetJids(ctx);
    if (!jids.length) throw new Error(`Tag member atau isi nomor setelah ${ctx.config.prefix}kick.`);

    const participants = group?.participants ?? [];
    const protectedJids = [
      ctx.socket.user?.id,
      ctx.socket.user?.lid,
      ctx.socket.user?.pn,
      ctx.senderJid,
      ctx.senderPhoneJid,
    ].filter(Boolean);
    if (jids.some((jid) => participantMatchesAny(
      findGroupParticipant(participants, jid) ?? { id: jid },
      protectedJids,
    ))) {
      throw new Error('Target kick tidak boleh merupakan bot atau pengirim command.');
    }

    const validMembers = jids.filter((jid) => findGroupParticipant(participants, jid));
    if (!validMembers.length) throw new Error('Target tidak ditemukan sebagai anggota group.');

    try {
      return await ctx.socket.groupParticipantsUpdate(ctx.chatId, validMembers, 'remove');
    } catch (error) {
      throw new Error(describeGroupOperationError(error, 'mengeluarkan'));
    }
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
    const labels = participants.map((jid) => {
      const participant = (group?.participants ?? []).find((item) => [item.id, item.lid, item.pn].includes(jid));
      const user = ctx.repositories?.users?.get?.(jid) ?? null;
      return resolveUserDisplay({
        jid,
        user,
        participant,
        pushName: participant?.notify ?? participant?.name ?? null,
        phoneJid: participant?.pn ?? null,
      }).label;
    });
    const lines = [
      '╭───〔 *TAGALL* 〕───',
      ...(introLines.length ? [...introLines, '│'] : []),
      ...labels.map((label) => `│ ${label}`),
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
