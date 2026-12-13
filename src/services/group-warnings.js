const SCOPE = 'group-user';
const KEY = 'warnings';

function normalizeUserJid(value) {
  const raw = String(value ?? '').trim();
  const separator = raw.indexOf('@');
  if (!raw || separator < 0) return null;
  const local = raw.slice(0, separator).split(':')[0];
  const server = raw.slice(separator + 1).toLowerCase();
  return local && server ? `${local}@${server}` : null;
}

function userJidKeys(value) {
  const values = Array.isArray(value) ? value : [value];
  const keys = new Set();
  for (const item of values) {
    const raw = String(item ?? '').trim();
    if (!raw) continue;
    keys.add(raw);
    const normalized = normalizeUserJid(raw);
    if (normalized) keys.add(normalized);
  }
  return [...keys];
}

function warningKey(groupJid, userJid) {
  return `${groupJid}:${userJid}`;
}

function readOne(repository, groupJid, userJid) {
  const raw = repository.settings.get(SCOPE, warningKey(groupJid, userJid), KEY, '0');
  const count = Number.parseInt(raw, 10);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function read(repository, groupJid, userJids) {
  return userJidKeys(userJids).reduce(
    (maximum, userJid) => Math.max(maximum, readOne(repository, groupJid, userJid)),
    0,
  );
}

function write(repository, groupJid, userJids, count) {
  const value = String(Math.max(0, count));
  for (const userJid of userJidKeys(userJids)) {
    repository.settings.set(SCOPE, warningKey(groupJid, userJid), KEY, value);
  }
}

export function createGroupWarningService(repositories) {
  return Object.freeze({
    get(groupJid, userJid) {
      return read(repositories, groupJid, userJid);
    },
    add(groupJid, userJid) {
      const count = read(repositories, groupJid, userJid) + 1;
      write(repositories, groupJid, userJid, count);
      return count;
    },
    remove(groupJid, userJid) {
      const count = Math.max(0, read(repositories, groupJid, userJid) - 1);
      write(repositories, groupJid, userJid, count);
      return count;
    },
    reset(groupJid, userJid) {
      write(repositories, groupJid, userJid, 0);
      return 0;
    },
  });
}


export const GROUP_WARNING_LIMIT = 5;

export async function kickAfterWarningLimit({ socket, groupJid, participant, warningCount }) {
  if (!socket || !groupJid?.endsWith('@g.us') || !participant || warningCount <= GROUP_WARNING_LIMIT) {
    return { kicked: false, reason: 'below_limit' };
  }
  if (participant.admin) return { kicked: false, reason: 'admin_exempt' };
  const targetJid = participant.id ?? participant.lid ?? participant.pn;
  if (!targetJid) return { kicked: false, reason: 'missing_target' };
  const result = await socket.groupParticipantsUpdate(groupJid, [targetJid], 'remove');
  return { kicked: true, targetJid, result };
}
