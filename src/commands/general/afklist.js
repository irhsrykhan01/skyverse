import { canonicalPhoneJid } from '../../security/bans.js';

function duration(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 1) return '< 1m';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  return [days ? days + 'h' : '', hours ? hours + 'j' : '', rest ? rest + 'm' : ''].filter(Boolean).join(' ') || '< 1m';
}

export function formatAfkDuration(ms) { return duration(ms); }

export const command = {
  name: 'afklist',
  description: 'Menampilkan anggota grup yang sedang AFK.',
  category: 'general',
  permission: 'user',
  usage: 'afklist',
  async execute(ctx) {
    if (!ctx.isGroup) return ctx.reply('Command .afklist hanya dapat digunakan di grup.');
    const db = ctx.economy.database;
    const rows = db.all("SELECT s.scope_id,s.value,u.number,u.push_name FROM settings s LEFT JOIN users u ON u.jid=s.scope_id WHERE s.scope='user' AND s.key='user.afk'");
    const seen = new Set();
    const active = rows.flatMap((row) => {
      try {
        const state = JSON.parse(row.value ?? '{}');
        if (!state.enabled || !Number.isFinite(Number(state.startedAt))) return [];
        const jid = canonicalPhoneJid(state.pn_jid ?? row.scope_id, ctx.repositories);
        if (!jid || seen.has(jid)) return [];
        const member = db.get('SELECT 1 AS found FROM economy_group_members WHERE group_jid=? AND user_jid IN (?,?) LIMIT 1',
          [ctx.chatId, row.scope_id, jid]);
        if (!member) return [];
        seen.add(jid);
        const name = String(row.push_name ?? '').replace(/@[a-z.]+/gi, '[ID]').replace(/[\n\r]/g, ' ').trim() || '+' + (row.number ?? jid.split('@')[0]);
        return [{ name, number: '+' + jid.split('@')[0], reason: String(state.reason ?? '').replace(/@[a-z.]+/gi, '[ID]').replace(/[\r\n]+/g, ' ').trim() || '-', startedAt: Number(state.startedAt) }];
      } catch { return []; }
    }).sort((a,b)=>a.startedAt-b.startedAt);
    if (!active.length) return ctx.reply('Tidak ada anggota grup yang sedang AFK.');
    const lines = ['*DAFTAR AFK GRUP*', ''];
    for (const [i,item] of active.slice(0,30).entries()) lines.push((i+1)+'. *'+item.name+'* ('+item.number+')', '   Alasan: '+item.reason, '   Durasi: '+duration(Date.now()-item.startedAt));
    if (active.length>30) lines.push('', 'Dan '+(active.length-30)+' anggota lainnya.');
    await ctx.reply(lines.join('\n'));
  },
};
