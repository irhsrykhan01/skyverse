import { TextDecoder } from 'node:util';
import { preserveMultilineText } from '../../utils/text.js';

const MAX_INPUT_LENGTH = 6000;

export function encodeBase64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64');
}

export function decodeBase64(value) {
  const input = String(value).replace(/\s+/g, '');
  if (!input || input.length > MAX_INPUT_LENGTH || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input)) {
    throw new Error('Data Base64 tidak valid atau terlalu panjang.');
  }
  const decoded = Buffer.from(input, 'base64');
  if (decoded.toString('base64') !== input) throw new Error('Format Base64 tidak valid.');
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(decoded);
  } catch {
    throw new Error('Hasil bukan teks UTF-8 yang valid.');
  }
}

export const command = {
  name: 'base64',
  description: 'Encode atau decode teks menggunakan Base64.',
  category: 'tools',
  aliases: ['b64'],
  usage: 'base64 <encode|decode> <teks>',
  examples: ['base64 encode SkyVerse', 'base64 decode U2t5VmVyc2U='],
  permission: 'user',
  minArgs: 2,
  maxArgs: null,
  cooldown: 1000,
  async execute(ctx) {
    const rawArgs = String(ctx.parsed.rawArgs ?? '');
    const modeMatch = rawArgs.match(/^(encode|decode)(?:[ \t\r\n]|$)/i);
    const mode = modeMatch?.[1] ?? '';
    const input = modeMatch
      ? preserveMultilineText(rawArgs.slice(modeMatch[0].length)).trim()
      : '';
    if (!input || input.length > MAX_INPUT_LENGTH) throw new Error(`Teks wajib diisi dan maksimal ${MAX_INPUT_LENGTH} karakter.`);
    let output;
    if (mode.toLowerCase() === 'encode') output = encodeBase64(input);
    else if (mode.toLowerCase() === 'decode') output = decodeBase64(input);
    else throw new Error('Pilih mode encode atau decode.');
    await ctx.reply(`*Base64 ${mode.toUpperCase()}*\n\n${output}`);
  },
};
