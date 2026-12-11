import { normalizeMessageContent } from '@whiskeysockets/baileys';

function unwrap(message) {
  let current = normalizeMessageContent(message?.message ?? message);
  if (current?.ephemeralMessage?.message) current = normalizeMessageContent(current.ephemeralMessage.message);
  if (current?.viewOnceMessage?.message) current = normalizeMessageContent(current.viewOnceMessage.message);
  if (current?.viewOnceMessageV2?.message) current = normalizeMessageContent(current.viewOnceMessageV2.message);
  return current;
}

export function getMentionedJid(message) {
  const content = unwrap(message);
  const context = content?.extendedTextMessage?.contextInfo
    ?? content?.imageMessage?.contextInfo
    ?? content?.videoMessage?.contextInfo
    ?? content?.documentMessage?.contextInfo
    ?? null;
  return context?.mentionedJid?.[0] ?? context?.participant ?? null;
}

export function getGroupTarget(message, args = []) {
  const mentioned = getMentionedJid(message);
  if (mentioned) return mentioned;
  const token = args.find((value) => /@|\d{7,}/.test(String(value)));
  if (!token) return null;
  const raw = String(token).trim();
  if (raw.includes('@')) return normalizeParticipantJid(raw);
  const number = raw.replace(/\D/g, '');
  return /^\d{7,15}$/.test(number) ? `${number}@s.whatsapp.net` : null;
}

function normalizeParticipantJid(value) {
  const raw = String(value ?? '').trim();
  const separator = raw.indexOf('@');
  if (separator < 0) return raw;
  const local = raw.slice(0, separator).split(':')[0];
  return local + raw.slice(separator);
}

export function findGroupParticipant(participants, jid) {
  if (!jid) return null;
  const target = normalizeParticipantJid(jid);
  return (Array.isArray(participants) ? participants : []).find((participant) =>
    [participant?.id, participant?.pn, participant?.lid]
      .filter(Boolean)
      .some((value) => normalizeParticipantJid(value) === target),
  ) ?? null;
}

export function participantMatchesAny(participant, jids = []) {
  const aliases = new Set(
    [participant?.id, participant?.pn, participant?.lid]
      .filter(Boolean)
      .map(normalizeParticipantJid),
  );
  return jids.filter(Boolean).some((jid) => aliases.has(normalizeParticipantJid(jid)));
}
