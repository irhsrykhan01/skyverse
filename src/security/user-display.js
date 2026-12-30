const MAX_DISPLAY_NAME_LENGTH = 48;

function cleanDisplayText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DISPLAY_NAME_LENGTH);
}

function normalizePhoneJid(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/:\d+@/, '@');
  return /^[1-9][0-9]{7,14}@s\.whatsapp\.net$/.test(normalized) ? normalized : null;
}

export function formatWhatsAppMention(value) {
  const jid = normalizePhoneJid(value);
  return jid ? '@' + jid.slice(0, jid.indexOf('@')) : null;
}

export function formatWhatsAppPhone(value) {
  const jid = normalizePhoneJid(value);
  if (!jid) return null;
  const digits = jid.slice(0, jid.indexOf('@'));
  if (digits.startsWith('62')) return '+' + digits.slice(0, 2) + ' ' + digits.slice(2).replace(/(\d{3,4})(?=\d)/g, '$1-');
  return '+' + digits.replace(/(\d{3,4})(?=\d)/g, '$1-');
}

function lastFourDigits(value) {
  if (typeof value !== 'string') return '????';
  const local = value.split('@')[0].split(':')[0];
  const digits = local.replace(/\D/g, '');
  return digits.slice(-4).padStart(4, '•');
}

export function resolveUserDisplay({
  jid = null,
  user = null,
  pushName = null,
  contact = null,
  participant = null,
  phoneJid = null,
  pnJid = null,
  phoneNumber = null,
  lidMapping = null,
} = {}) {
  const nameCandidates = [
    user?.push_name, user?.name, user?.username,
    contact?.name, contact?.notify, contact?.pushName,
    participant?.name, participant?.notify,
    lidMapping?.display_name,
    pushName,
  ];
  const name = nameCandidates.map(cleanDisplayText).find(Boolean) ?? null;
  if (name) return Object.freeze({ name, phone: null, label: name, mentionLabel: '@' + name });

  const mapped = typeof lidMapping === 'function' ? lidMapping(jid) : lidMapping;
  const resolvedPhone = [phoneJid, pnJid, participant?.pn, participant?.phoneNumber,
    participant?.id, contact?.pn, contact?.phoneNumber, contact?.phone, lidMapping?.pn_jid, mapped,
    user?.number ? String(user.number) + '@s.whatsapp.net' : null,
    phoneNumber ? String(phoneNumber).replace(/^\+/, '') + '@s.whatsapp.net' : null,
    jid?.endsWith('@s.whatsapp.net') ? jid : null,
  ].map(normalizePhoneJid).find(Boolean) ?? null;
  const phone = formatWhatsAppPhone(resolvedPhone);
  if (phone) return Object.freeze({ name: null, phone, label: phone, mentionLabel: '@' + phone });

  const label = 'Pengguna ••' + lastFourDigits(jid);
  return Object.freeze({ name: null, phone: null, label, mentionLabel: '@' + label });
}

export function formatMentionLabel(identity = {}) {
  return resolveUserDisplay(identity).mentionLabel;
}
