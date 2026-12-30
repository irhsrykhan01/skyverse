import { ECONOMY_CONFIG } from '../../economy/config.js';
import { resolveUserDisplay } from '../../security/user-display.js';

const TRANSACTION_LABELS = Object.freeze({
  credit: 'Reward masuk',
  debit: 'Pengeluaran',
  transfer_out: 'Transfer keluar',
  transfer_in: 'Transfer masuk',
  transfer_fee: 'Fee transfer',
  steal_in: 'Hasil mencuri',
  steal_out: 'Coin dicuri',
  steal_fine: 'Denda gagal mencuri',
  premium_bonus: 'Bonus Premium',
  admin_reset: 'Reset wallet',
});

function formatAmount(value) {
  return Number(value || 0).toLocaleString('id-ID');
}

function formatTransaction(row, balanceDisplay, ctx) {
  const amount = Number(row.amount) || 0;
  const isIncoming = ['credit', 'transfer_in', 'premium_bonus', 'steal_in'].includes(row.type);
  const isOutgoing = ['debit', 'transfer_out', 'transfer_fee', 'steal_out', 'steal_fine'].includes(row.type);
  const sign = isIncoming ? '+' : isOutgoing ? '−' : '';
  const label = TRANSACTION_LABELS[row.type] ?? row.type;
  let detail = row.reason || '';
  if (row.type === 'transfer_fee') detail = 'Biaya transfer 5%';
  else if (row.type === 'transfer_out' || row.type === 'transfer_in') {
    const jid = String(detail);
    if (jid.includes('@')) {
      const user = ctx?.repositories?.users?.get?.(jid) ?? null;
      detail = (row.type === 'transfer_out' ? 'Ke ' : 'Dari ')
        + resolveUserDisplay({ jid, user, pushName: user?.push_name ?? null }).label;
    } else {
      detail = (row.type === 'transfer_out' ? 'Ke ' : 'Dari ') + detail;
    }
  } else if (detail.startsWith('redeem:')) detail = 'Redeem ' + detail.slice('redeem:'.length);
  else if (detail.startsWith('game:')) detail = 'Reward game ' + detail.slice('game:'.length);
  else if (detail.startsWith('attendance:')) detail = 'Absensi ' + detail.slice('attendance:'.length);
  else if (detail.startsWith('hourly:')) detail = 'Hourly claim';
  else if (detail.startsWith('daily:')) detail = 'Daily claim';
  const date = new Intl.DateTimeFormat('id-ID', {
    timeZone: ECONOMY_CONFIG.timezone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(Number(row.created_at)));
  const balance = formatAmount(row.balance_after);
  return [
    date + ' · ' + label,
    sign + formatAmount(amount) + ' ' + ECONOMY_CONFIG.currency.symbol
      + (detail ? ' · ' + detail : ''),
    'Saldo setelah transaksi: ' + balanceDisplay + ' ' + ECONOMY_CONFIG.currency.symbol,
  ].join('\n');
}

export const command = {
  name: 'transactions',
  description: 'Melihat riwayat transaksi Coin.',
  category: 'economy',
  access: 'npc',
  aliases: ['historyeco'],
  usage: 'transactions',
  permission: 'user',
  minArgs: 0,
  maxArgs: 0,
  cooldown: 0,
  cost: 0,
  async execute(ctx) {
    const wallet = ctx.economy.getWallet(ctx.senderJid, { pushName: ctx.message?.pushName ?? null });
    const rows = ctx.economy.history(ctx.senderJid, 10);
    if (!rows.length) {
      await ctx.reply('Belum ada riwayat transaksi.');
      return;
    }
    const lines = rows.map((row) => formatTransaction(row, wallet.coinDisplay, ctx));
    await ctx.reply([
      '📜 *RIWAYAT TRANSAKSI COIN*',
      '10 transaksi terbaru · Zona waktu ' + ECONOMY_CONFIG.timezone,
      '',
      ...lines.flatMap((line) => [line, '']),
    ].join('\n').trim());
  },
};
