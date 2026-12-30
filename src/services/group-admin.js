import { getGroupTarget, getMentionedJid, findGroupParticipant, participantMatchesAny } from './group-target.js';
import { canonicalPhoneJid } from '../security/bans.js';
import { resolveUserDisplay } from '../security/user-display.js';
import { normalizeMessageContent } from '@whiskeysockets/baileys';

function numberJid(value, repositories) {
  return canonicalPhoneJid(value, repositories) ?? (String(value ?? '').endsWith('@s.whatsapp.net') ? phoneInput(String(value).split('@')[0]) : null);
}
function rawTarget(ctx) {
  const mentioned = getMentionedJid(ctx.message);
  if (mentioned) return mentioned;
  const tokens = Array.isArray(ctx.parsed?.args) ? ctx.parsed.args.map(String) : String(ctx.parsed?.rawArgs ?? '').trim().split(/\s+/);
  let digits = '';
  for (const token of tokens) {
    if (/^\d+(m|j|hr|d)$/i.test(token)) break;
    if (token.includes('@')) return token;
    const part = token.replace(/\D/g,'');
    if (!part) break;
    digits += part;
    if (digits.length >= 10) break;
  }
  if (/^\d{10,15}$/.test(digits)) return digits;
  return getGroupTarget(ctx.message,ctx.parsed?.args ?? []);
}
function phoneInput(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  else if (digits.startsWith('8')) digits = '62' + digits;
  return /^\d{10,15}$/.test(digits) ? digits + '@s.whatsapp.net' : null;
}
async function guard(ctx, action) {
  if (!ctx?.isGroup || !String(ctx.chatId ?? '').endsWith('@g.us')) throw new Error('Command ini hanya dapat digunakan di grup.');
  if (!ctx.isOwner && !(await ctx.isAdmin?.())) throw new Error('Hanya admin grup atau Owner yang dapat menggunakan command ini.');
  const group = await metadata(ctx);
  const botAliases = [ctx.socket?.user?.id,ctx.socket?.user?.pn,ctx.socket?.user?.lid].filter(Boolean);
  const botParticipant = (group?.participants ?? []).find((item) => participantMatchesAny(item,botAliases));
  if (!botParticipant?.admin) {
    try {
      const capability = await ctx.capabilities?.requireAdmin?.(ctx.chatId);
      if (!capability?.known || !capability.isAdmin) throw new Error('Bot harus menjadi admin grup untuk ' + action + '.');
    } catch (error) {
      throw new Error(error?.message || 'Bot harus menjadi admin grup untuk ' + action + '.');
    }
  }
}
async function metadata(ctx) {
  try { return await ctx.getGroupMetadata?.(); } catch { return null; }
}
function resultStatus(item) {
  const status = Number(item?.status ?? item?.code ?? 200);
  return Number.isFinite(status) ? status : 200;
}
function display(ctx, jid, participant) {
  const phone = participant?.pn ?? (jid?.endsWith('@s.whatsapp.net') ? jid : null);
  return resolveUserDisplay({ jid: phone ?? jid, participant, phoneJid: phone,
    user: ctx.repositories?.users?.get?.(phone ?? jid), pushName: participant?.notify ?? participant?.name }).label;
}
async function participantAction(ctx, action) {
  await guard(ctx, action === 'promote' ? 'promote member' : 'demote member');
  const group = await metadata(ctx);
  const raw = rawTarget(ctx);
  const canonical = numberJid(raw, ctx.repositories) ?? phoneInput(raw);
  if (!canonical) throw new Error('Target tidak valid. Gunakan mention, reply, atau nomor 08xx.');
  const target = numberJid(canonical, ctx.repositories);
  const participant = findGroupParticipant(group?.participants, target);
  if (!participant) throw new Error('Target tidak ditemukan sebagai anggota grup.');
  const botAliases = [ctx.socket?.user?.id,ctx.socket?.user?.pn,ctx.socket?.user?.lid].filter(Boolean);
  if (participantMatchesAny(participant, botAliases)) throw new Error('Bot tidak dapat menjadi target tindakan ini.');
  if (action === 'demote' && (participant.admin === 'superadmin' || (participant.admin === 'superadmin' || numberJid(ctx.config?.ownerNumber,ctx.repositories) === numberJid(participant.pn ?? target,ctx.repositories)))) {
    throw new Error('Owner grup tidak dapat diturunkan.');
  }
  const jid = numberJid(participant.pn ?? target, ctx.repositories);
  if (!jid) throw new Error('Identitas target belum dapat dipetakan ke nomor WhatsApp canonical.');
  const result = await ctx.socket.groupParticipantsUpdate(ctx.chatId,[jid],action);
  const entry = Array.isArray(result) ? result[0] : result;
  const status = resultStatus(entry);
  if (status !== 200) throw new Error('WhatsApp gagal ' + action + ' ' + display(ctx,jid,participant) + ' (status ' + status + ').');
  await ctx.reply('Berhasil ' + (action === 'promote' ? 'menjadikan admin: ' : 'menurunkan admin: ') + display(ctx,jid,participant) + '.');
}
async function add(ctx) {
  await guard(ctx,'menambahkan anggota');
  const raw = rawTarget(ctx);
  const quoted = ctx.message?.message?.extendedTextMessage?.contextInfo?.participant;
  const jid = quoted ? numberJid(quoted,ctx.repositories) : (String(raw ?? '').includes('@') ? numberJid(raw,ctx.repositories) : phoneInput(raw));
  if (!jid) throw new Error('Nomor tidak valid. Masukkan nomor 10–15 digit, misalnya 08xx.');
  let result;
  try { result = await ctx.socket.groupParticipantsUpdate(ctx.chatId,[jid],'add'); }
  catch (error) { throw new Error('Gagal menambahkan anggota: ' + (error?.message ?? 'WhatsApp tidak merespons.')); }
  const entry = Array.isArray(result) ? result.find((item) => numberJid(item?.jid,ctx.repositories) === jid) ?? result[0] : result;
  const status = resultStatus(entry);
  if (status === 200) return ctx.reply('Berhasil menambahkan ' + display(ctx,jid,null) + ' ke grup.');
  if (status === 403) {
    let link = '';
    try { const code = await ctx.socket.groupInviteCode(ctx.chatId); if (code) link = '\nLink undangan: https://chat.whatsapp.com/' + code; } catch {}
    return ctx.reply('Privasi pengguna menolak undangan langsung. Kirimkan link undangan grup berikut agar pengguna dapat bergabung.' + link);
  }
  if (status === 409) return ctx.reply('Pengguna tersebut sudah berada di dalam grup.');
  return ctx.reply('Tidak dapat menambahkan pengguna (status ' + status + '). Periksa nomor dan coba lagi.');
}
function parseDuration(token) {
  if (!token) return { expiresAt: null, consumed: 0 };
  const match = /^(\d{1,6})(m|j|hr|d)$/i.exec(token);
  if (!match) return null;
  const unit = match[2].toLowerCase();
  const multiplier = unit === 'm' ? 60_000 : unit === 'j' ? 3_600_000 : 86_400_000;
  const amount = Number(match[1]);
  if (!amount || amount > 3650) return null;
  return { expiresAt: Date.now() + amount * multiplier, consumed: 1 };
}
async function mute(ctx) {
  await guard(ctx,'mute anggota');
  const group = await metadata(ctx);
  const raw = rawTarget(ctx);
  const target = numberJid(raw,ctx.repositories) ?? phoneInput(raw);
  if (!target) throw new Error('Target tidak valid. Gunakan mention, reply, atau nomor 08xx.');
  const participant = findGroupParticipant(group?.participants,target);
  if (!participant) throw new Error('Target bukan anggota grup.');
  if (participantMatchesAny(participant,[ctx.senderJid,ctx.senderPhoneJid,ctx.socket?.user?.id,ctx.socket?.user?.pn,ctx.socket?.user?.lid])) throw new Error('Tidak dapat mute diri sendiri atau bot.');
  if (participant.admin || (participant.admin === 'superadmin' || numberJid(ctx.config?.ownerNumber,ctx.repositories) === numberJid(participant.pn ?? target,ctx.repositories))) throw new Error('Admin dan Owner kebal dari mute.');
  const args = [...(ctx.parsed.args ?? [])].filter((item)=>!String(item).includes('@'));
  const durationToken = args.find((item)=>/^\d+(m|j|hr|d)$/i.test(String(item)));
  const duration = parseDuration(durationToken);
  if (durationToken && !duration) throw new Error('Durasi tidak valid. Gunakan 10m, 2j, 1hr, atau 3d.');
  const reasonParts=[...(ctx.parsed.args ?? [])].map(String);
  if(reasonParts.length&&reasonParts[0].includes('@')) reasonParts.shift();
  else {
    let targetDigits='';
    while(reasonParts.length&&/^\D*\d[\d\s()+.-]*$/.test(reasonParts[0])&&!/^\d+(m|j|hr|d)$/i.test(reasonParts[0])) {
      targetDigits+=reasonParts[0].replace(/\D/g,'');
      reasonParts.shift();
      if(targetDigits.length>=10) break;
    }
  }
  const durationIndex=durationToken?reasonParts.findIndex((item)=>item===String(durationToken)): -1;
  if(durationIndex>=0) reasonParts.splice(durationIndex,1);
  const reason=reasonParts.join(' ').trim()||null;
  const userJid = numberJid(participant.pn ?? target,ctx.repositories);
  if (!userJid) throw new Error('Identitas target belum dapat dipetakan ke nomor canonical.');
  ctx.economy.database.exec('INSERT OR REPLACE INTO muted_users (group_jid,user_jid,muted_by,reason,expires_at,created_at) VALUES (?,?,?,?,?,?)',
    [ctx.chatId,userJid,numberJid(ctx.senderPhoneJid ?? ctx.senderJid,ctx.repositories),reason,duration?.expiresAt ?? null,Date.now()]);
  await ctx.reply('Berhasil mute ' + display(ctx,userJid,participant) + (duration ? ' selama ' + durationToken : ' sampai di-unmute') + '.');
}
async function unmute(ctx) {
  await guard(ctx,'unmute anggota');
  const raw=rawTarget(ctx), target=String(raw ?? '').includes('@') ? numberJid(raw,ctx.repositories) : phoneInput(raw);
  if(!target) throw new Error('Target tidak valid. Gunakan mention, reply, atau nomor 08xx.');
  const participant=findGroupParticipant((await metadata(ctx))?.participants,target);
  const jid=numberJid(participant?.pn ?? target,ctx.repositories);
  if(!jid) throw new Error('Identitas target belum dapat dipetakan ke nomor canonical.');
  const existing=ctx.economy.database.get('SELECT 1 AS found FROM muted_users WHERE group_jid=? AND user_jid=?',[ctx.chatId,jid]);
  if(!existing) return ctx.reply('Pengguna tersebut tidak sedang di-mute.');
  ctx.economy.database.exec('DELETE FROM muted_users WHERE group_jid=? AND user_jid=?',[ctx.chatId,jid]);
  await ctx.reply('Mute berhasil dicabut untuk ' + display(ctx,jid,participant) + '.');
}
async function setgc(ctx) {
  await guard(ctx,'mengubah pengaturan grup');
  const raw=String(ctx.parsed.rawArgs ?? '').trim();
  const [sub,...rest]=raw.split(/\s+/);
  const value=rest.join(' ').trim();
  const mode=String(sub ?? '').toLowerCase();
  if(mode==='name') {
    if(!value || value.length>100) throw new Error('Nama grup wajib 1–100 karakter.');
    await ctx.socket.groupUpdateSubject(ctx.chatId,value); return ctx.reply('Nama grup berhasil diperbarui.');
  }
  if(mode==='desk'||mode==='desc') {
    if(value.length>2048) throw new Error('Deskripsi maksimal 2048 karakter.');
    await ctx.socket.groupUpdateDescription(ctx.chatId,value==='-'?'':value); return ctx.reply('Deskripsi grup berhasil diperbarui.');
  }
  if(mode==='pp') {
    const content=normalizeMessageContent(ctx.message?.message ?? {});
    const contextInfo=content?.extendedTextMessage?.contextInfo ?? content?.imageMessage?.contextInfo ?? null;
    const quoted=contextInfo?.quotedMessage ? normalizeMessageContent(contextInfo.quotedMessage) : null;
    const imageMessage=content?.imageMessage ?? quoted?.imageMessage;
    if(!imageMessage) throw new Error('Kirim atau reply gambar untuk mengubah foto grup.');
    if(Number(imageMessage.fileLength ?? 0)>5*1024*1024) throw new Error('Ukuran gambar maksimal 5 MB.');
    const mediaMessage=quoted?.imageMessage ? {...ctx.message,message:contextInfo.quotedMessage} : ctx.message;
    let buffer=await ctx.media.download(mediaMessage);
    if(!Buffer.isBuffer(buffer)||buffer.length===0||buffer.length>5*1024*1024) throw new Error('Gambar tidak valid atau melebihi 5 MB.');
    try {
      const { createCanvas, loadImage } = await import('canvas');
      const image = await loadImage(buffer);
      const canvas = createCanvas(640,640);
      const drawing = canvas.getContext('2d');
      const scale = Math.max(640 / image.width,640 / image.height);
      const width = image.width * scale, height = image.height * scale;
      drawing.drawImage(image,(640-width)/2,(640-height)/2,width,height);
      buffer = canvas.toBuffer('image/jpeg',{quality:0.9});
    } catch (error) {
      if (String(error?.code ?? '').includes('MODULE_NOT_FOUND')) {
        // Keep the validated original buffer when the optional image runtime is unavailable.
      } else {
        throw new Error('Gambar tidak dapat diproses: ' + (error?.message ?? 'format tidak didukung.'));
      }
    }
    await ctx.socket.updateProfilePicture(ctx.chatId,buffer); return ctx.reply('Foto grup berhasil diperbarui.');
  }
  throw new Error('Panduan: .setgc name <nama baru> | .setgc desk <deskripsi baru atau -> | .setgc pp (kirim/reply gambar).');
}
async function simple(ctx, action) {
  await guard(ctx,action==='revoke'?'mereset link undangan':'mengubah mode grup');
  try {
    if(action==='revoke') {
      await ctx.socket.groupRevokeInvite(ctx.chatId);
      let code=null; try { code=await ctx.socket.groupInviteCode(ctx.chatId); } catch {}
      return ctx.reply('Link undangan grup berhasil di-reset.'+(code?'\nLink baru: https://chat.whatsapp.com/'+code:''));
    }
    await ctx.socket.groupSettingUpdate(ctx.chatId,action==='open'?'not_announcement':'announcement');
    return ctx.reply(action==='open'?'Grup berhasil dibuka. Semua anggota dapat mengirim pesan.':'Grup berhasil ditutup. Hanya admin yang dapat mengirim pesan.');
  } catch (error) {
    throw new Error('WhatsApp belum dapat menyelesaikan tindakan grup. Pastikan bot masih admin dan coba lagi. ('+(error?.message ?? 'permintaan gagal')+')');
  }
}
async function poll(ctx) {
  await guard(ctx,'membuat polling');
  const parts=String(ctx.parsed.rawArgs ?? '').split('|').map((v)=>v.trim());
  const name=parts.shift() ?? '';
  const values=parts.filter(Boolean);
  if(!name||name.length>255) throw new Error('Pertanyaan polling wajib 1–255 karakter.');
  if(values.length<2||values.length>12) throw new Error('Polling harus memiliki 2–12 opsi.');
  if(values.some((v)=>v.length>100)) throw new Error('Setiap opsi maksimal 100 karakter.');
  if(new Set(values.map((v)=>v.toLocaleLowerCase())).size!==values.length) throw new Error('Opsi polling tidak boleh duplikat.');
  await ctx.socket.sendMessage(ctx.chatId,{poll:{name,values,selectableCount:1}});
}
export async function executeGroupAdmin(ctx, action) {
  if(action==='open'||action==='close'||action==='revoke') return simple(ctx,action);
  if(action==='promote'||action==='demote') return participantAction(ctx,action);
  if(action==='add') return add(ctx);
  if(action==='mute') return mute(ctx);
  if(action==='unmute') return unmute(ctx);
  if(action==='setgc') return setgc(ctx);
  if(action==='poll') return poll(ctx);
  throw new Error('Command admin grup tidak dikenal.');
}
