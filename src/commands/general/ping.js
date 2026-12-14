export function formatPingResponse(latency) {
  const milliseconds = Math.max(0, Math.floor(Number(latency) || 0));
  return `Kecepatan Latensi Bot: ${milliseconds} ms\\nStatus: aktif`;
}

export const command = {
  name: 'ping',
  description: 'Mengecek latensi SkyVerse.',
  category: 'general',
  aliases: ['p'],
  permission: 'user',
  async execute(ctx) {
    // Channel clients may not support editing a previously sent message.
    if (ctx.isChannel || ctx.isBroadcast) {
      await ctx.reply('Kecepatan Latensi Bot: -');
      return;
    }

    const started = Date.now();
    const sent = await ctx.reply('Mengukur latensi...');
    const latency = Date.now() - started;
    const response = `Kecepatan Latensi Bot: ${latency} ms\nStatus: aktif`;

    if (sent?.key) {
      try {
        await ctx.socket.sendMessage(ctx.chatId, {
          text: response,
          edit: sent.key,
        });
        return;
      } catch {
        // Fall through to a regular reply when message editing is unsupported.
      }
    }

    await ctx.reply(response);
  },
};
