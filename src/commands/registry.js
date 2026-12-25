import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { suggestNameMatches } from '../utils/similarity.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const BLOCKED_COMMANDS = new Set(['qc', 'schannel', 'sch', 'sendstc']);
const PERMISSION_ORDER = Object.freeze({ user: 0, admin: 1, owner: 2 });

// Command access groups and menu visibility follow the same permission tiers.
export const ACCESS_GROUPS = Object.freeze({
  owner: 'Owner',
  admin: 'Admin',
  premium: 'Premium',
  npc: 'Npc',
});

function normalizeAccess(access, permission) {
  const value = String(access ?? '').trim().toLowerCase();
  if (Object.hasOwn(ACCESS_GROUPS, value)) return value;
  if (permission === 'owner') return 'owner';
  if (permission === 'admin') return 'admin';
  return 'npc';
}

async function findCommandFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await findCommandFiles(fullPath));
    else if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.startsWith('_') && entry.name !== 'registry.js') files.push(fullPath);
  }
  return files;
}

function normalizeAliases(aliases) {
  return [...new Set((Array.isArray(aliases) ? aliases : []).map((alias) => String(alias).trim().toLowerCase()).filter(Boolean))];
}

function validateCommand(command, file) {
  if (!command || typeof command !== 'object') throw new Error(`Invalid command export: ${file}`);
  if (!command.name || typeof command.execute !== 'function') throw new Error(`Command ${file} must export name and execute()`);
  const name = String(command.name).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw new Error(`Invalid command name: ${command.name}`);
  const permission = String(command.permission ?? 'user').toLowerCase();
  if (!['user', 'admin', 'owner'].includes(permission)) throw new Error(`Invalid permission for ${name}: ${permission}`);
  const access = normalizeAccess(command.access, permission);
  if ((access === 'owner' && permission !== 'owner')
    || (access === 'admin' && permission !== 'admin')) {
    throw new Error('Command access/permission mismatch for ' + name + ': access=' + access + ', permission=' + permission);
  }
  const minArgs = Number.isInteger(command.minArgs) && command.minArgs >= 0 ? command.minArgs : 0;
  const maxArgs = Number.isInteger(command.maxArgs) && command.maxArgs >= minArgs ? command.maxArgs : null;
  const cooldown = Number.isFinite(command.cooldown) && command.cooldown > 0 ? command.cooldown : 0;
  const cost = Number.isFinite(command.cost) && command.cost > 0 ? Math.floor(command.cost) : 0;
  const category = String(command.category ?? 'general').trim().toLowerCase() || 'general';
  const limitCost = Number.isFinite(command.limitCost) && command.limitCost > 0
    ? Math.floor(command.limitCost)
    : (['downloader', 'sticker', 'sticker-media'].includes(category) || ['hd', 'removebg', 'iqc'].includes(name) ? 1 : 0);
  const blocked = BLOCKED_COMMANDS.has(name);
  return Object.freeze({
    ...command,
    name,
    category,
    description: String(command.description ?? 'No description available.'),
    aliases: normalizeAliases(command.aliases),
    usage: command.usage ? String(command.usage) : null,
    examples: Array.isArray(command.examples) ? command.examples.map(String) : [],
    permission,
    access,
    accessLabel: ACCESS_GROUPS[access],
    minArgs,
    maxArgs,
    cooldown,
    cost,
    limitCost,
    hidden: blocked || command.hidden === true,
    enabled: !blocked && command.enabled !== false,
  });
}

export async function createCommandRegistry() {
  const commands = new Map();
  const aliases = new Map();
  const files = await findCommandFiles(ROOT);

  for (const file of files) {
    const module = await import(pathToFileURL(file).href);
    const command = validateCommand(module.default ?? module.command, file);
    const key = command.name;
    if (commands.has(key) || aliases.has(key)) throw new Error(`Duplicate command: ${command.name}`);
    commands.set(key, command);
    for (const alias of command.aliases) {
      if (aliases.has(alias) || commands.has(alias)) throw new Error(`Duplicate command alias: ${alias}`);
      aliases.set(alias, key);
    }
  }

  function resolve(name) {
    const key = String(name).trim().toLowerCase();
    const command = commands.get(key) ?? commands.get(aliases.get(key));
    return command?.enabled === false ? undefined : command;
  }

  function all({ includeHidden = true, includeDisabled = false } = {}) {
    return [...commands.values()]
      .filter((command) => (includeHidden || !command.hidden) && (includeDisabled || command.enabled))
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }

  function byCategory({ includeHidden = false } = {}) {
    const groups = new Map();
    for (const command of all({ includeHidden })) {
      if (!groups.has(command.category)) groups.set(command.category, []);
      groups.get(command.category).push(command);
    }
    return groups;
  }

  function byAccess({ includeHidden = false } = {}) {
    const groups = new Map(Object.keys(ACCESS_GROUPS).map((access) => [access, []]));
    for (const command of all({ includeHidden })) groups.get(command.access).push(command);
    return groups;
  }

  // Menu data is derived from the live registry and the chat type. Group-only
  // commands are not advertised in private chats; channel messages only expose
  // the delete action currently supported by the message engine.
  function availableForChat(chatType = 'group', permissionLevel = 'user', { isPremium = false } = {}) {
    const level = PERMISSION_ORDER[permissionLevel] ?? PERMISSION_ORDER.user;
    const isOwner = permissionLevel === 'owner';
    const commands = all({ includeHidden: false }).filter((command) =>
      (PERMISSION_ORDER[command.permission] ?? 0) <= level
      && (command.access !== 'premium' || isPremium || isOwner),
    );
    if (chatType === 'private') return commands.filter((command) => command.category !== 'group');
    if (chatType === 'channel') return commands.filter((command) => command.name === 'delete');
    return commands;
  }

  function suggest(name) {
    const commandByCandidate = new Map();
    for (const command of all({ includeHidden: false })) {
      for (const candidate of [command.name, ...command.aliases]) commandByCandidate.set(candidate, command.name);
    }
    const matches = suggestNameMatches(name, [...commandByCandidate.keys()], 6);
    const bestByCommand = new Map();
    for (const match of matches) {
      const commandName = commandByCandidate.get(match.name);
      const previous = bestByCommand.get(commandName);
      if (!previous || match.score > previous.score) bestByCommand.set(commandName, { name: commandName, score: match.score });
    }
    return [...bestByCommand.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, 3);
  }

  return Object.freeze({ resolve, all, byCategory, byAccess, availableForChat, suggest });
}
