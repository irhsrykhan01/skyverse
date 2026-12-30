import { startSuitChallenge } from '../../games/stage2.js';

function getReplyTarget(message) {
  const content = message?.message ?? message ?? {};
  const context = content.extendedTextMessage?.contextInfo
    ?? content.imageMessage?.contextInfo
    ?? content.videoMessage?.contextInfo
    ?? content.documentMessage?.contextInfo
    ?? null;
  return context?.participant ?? context?.participantAlt ?? null;
}

export const command = {
  name: 'suit',
  description: 'Tantang anggota grup bermain batu-gunting-kertas.',
  category: 'games',
  aliases: [],
  usage: 'suit @pemain [taruhan 0 atau 25–250]',
  permission: 'user',
  minArgs: 0,
  maxArgs: 2,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    if (!ctx.isGroup) return ctx.reply('.suit hanya dapat dimulai dari grup.');
    const mentioned = ctx.message?.message?.extendedTextMessage?.contextInfo?.mentionedJid ?? [];
    const target = mentioned.find(Boolean) ?? getReplyTarget(ctx.message);
    if (!target) return ctx.reply('Tag anggota grup atau reply pesan anggota yang ingin ditantang.');
    const rawStake = [...(ctx.parsed?.args ?? [])].reverse().find((value) => /^\\d+$/.test(String(value))) ?? '0';
    if (!/^\d+$/.test(String(rawStake))) return ctx.reply('Taruhan harus berupa angka 0 atau 25–250 Coin.');
    const stake = Number(rawStake);
    await startSuitChallenge(ctx, target, stake);
  },
};
