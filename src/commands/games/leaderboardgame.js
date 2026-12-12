import { GAME_LABELS } from '../../games/manager.js';

const ALIASES = Object.freeze({
  pokemon: 'tebakpokemon',
  bendera: 'tebakbendera',
  karakter: 'tebakkarakter',
  gambar: 'tebakgambar',
  kata: 'susunkata',
});

export const command = {
  name: 'leaderboardgame',
  description: 'Menampilkan peringkat poin permainan SkyVerse.',
  category: 'games',
  aliases: ['gameleaderboard', 'lbgame'],
  usage: 'leaderboardgame [quiz|tebakgambar|tebakpokemon|tebakbendera|susunkata|tebakkarakter]',
  permission: 'user',
  minArgs: 0,
  maxArgs: 1,
  cooldown: 3000,
  cost: 0,
  async execute(ctx) {
    const requested = String(ctx.parsed.args[0] ?? '').trim().toLowerCase();
    const game = ALIASES[requested] ?? requested;
    if (game && !Object.hasOwn(GAME_LABELS, game)) {
      await ctx.reply('Game tidak dikenal. Gunakan salah satu nama command game yang tersedia.');
      return;
    }
    const rows = ctx.repositories.games.leaderboard(game || null, 10);
    if (!rows.length) {
      await ctx.reply('Leaderboard masih kosong. Mainkan salah satu game terlebih dahulu!');
      return;
    }
    const title = game ? 'LEADERBOARD ' + GAME_LABELS[game] : 'LEADERBOARD GAME SKYVERSE';
    const lines = ['🏆 *' + title + '*', ''];
    rows.forEach((row, index) => {
      lines.push((index + 1) + '. ' + (row.name || row.user_jid) + ' — ' + row.points + ' poin (' + row.wins + ' menang)');
    });
    await ctx.reply(lines.join('\n'));
  },
};
