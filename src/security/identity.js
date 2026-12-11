function stripJidDevice(value) {
  return String(value ?? '').trim().split('@')[0].split(':')[0];
}

export function normalizePhoneNumber(value) {
  if (!value) return null;
  const digits = stripJidDevice(value).replace(/\D/g, '');
  return digits || null;
}

export function createIdentity({ config }) {
  const ownerNumber = normalizePhoneNumber(config.ownerNumber);

  function isOwner(jidOrNumber) {
    if (!ownerNumber || !jidOrNumber) return false;
    const value = String(jidOrNumber).trim();
    // Only phone-number JIDs or plain phone numbers can establish owner identity.
    // LID/group/channel identifiers are not phone numbers, even if their local
    // numeric portion happens to equal the configured owner number.
    if (value.includes('@') && !value.endsWith('@s.whatsapp.net')) return false;
    return normalizePhoneNumber(value) === ownerNumber;
  }

  return Object.freeze({
    ownerNumber,
    isOwner,
  });
}
