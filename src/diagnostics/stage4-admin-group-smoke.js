import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase } from '../database/database.js';
import { migrateMuteSchema, shouldBlockMutedSender } from '../security/mutes.js';
import { canonicalPhoneJid } from '../security/bans.js';
import { createCommandRegistry } from '../commands/registry.js';

const root=await mkdtemp(join(tmpdir(),'skyverse-stage4-smoke-'));
let database;
try {
  database=await createDatabase(join(root,'stage4.sqlite'),{info(){},warn(){},error(){}});
  const calls=[];
  const proxy={
    exec(sql,params){calls.push(String(sql));assert.equal((String(sql).match(/;/g)??[]).length,0,'database.exec must execute one SQL statement');return database.exec(sql,params);},
    get:(...args)=>database.get(...args),all:(...args)=>database.all(...args),
    transaction:(fn)=>database.transaction(fn),
  };
  migrateMuteSchema(proxy);
  migrateMuteSchema(proxy);
  assert.ok(database.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='muted_users'"));
  assert.ok(database.get("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_muted_users_expires_at'"));
  assert.equal(calls.filter((sql)=>sql.startsWith('CREATE TABLE IF NOT EXISTS muted_users')).length,1);
  assert.equal(calls.filter((sql)=>sql.startsWith('CREATE INDEX')).length,1);
  const pn='628111111111@s.whatsapp.net',lid='111111111111111'+String.fromCharCode(64)+'lid',group='120363000000000001@g.us';
  const repositories={users:{getPhoneJidByLid:(value)=>value===lid?pn:null,getIdentityMapping:(value)=>value===lid?{pn_jid:pn}:null}};
  assert.equal(canonicalPhoneJid(lid,repositories),pn);
  assert.equal(canonicalPhoneJid('08111111111',repositories),pn);
  const metadata={participants:[{id:pn,pn,admin:null},{id:'628777777777@s.whatsapp.net',admin:'admin'},{id:'628999999999@s.whatsapp.net',admin:'superadmin'}]};
  const socket={user:{id:'628555555555@s.whatsapp.net',pn:'628555555555@s.whatsapp.net'},sendMessage:async()=>({})};
  const message={key:{id:'mute-test',remoteJid:group,participant:pn}};
  assert.equal(shouldBlockMutedSender({database,chatId:group,senderJid:lid,senderPhoneJid:null,repositories,identity:{isOwner:()=>false},metadata,socket,message}),false);
  database.exec('INSERT INTO muted_users(group_jid,user_jid,muted_by,reason,expires_at,created_at) VALUES(?,?,?,?,?,?)',[group,pn,'628555555555@s.whatsapp.net','test',null,Date.now()]);
  assert.equal(shouldBlockMutedSender({database,chatId:group,senderJid:lid,senderPhoneJid:null,repositories,identity:{isOwner:()=>false},metadata,socket,message}),true);
  assert.equal(shouldBlockMutedSender({database,chatId:group,senderJid:lid,senderPhoneJid:null,repositories,identity:{isOwner:()=>true},metadata,socket,message}),false);
  assert.equal(shouldBlockMutedSender({database:{},chatId:group,senderJid:lid,message,metadata,socket}),false);\n  assert.equal(shouldBlockMutedSender({database,chatId:group,senderJid:lid,senderPhoneJid:null,repositories,identity:{isOwner:()=>false},metadata:undefined,socket,message}),false);
  database.exec('UPDATE muted_users SET expires_at=? WHERE group_jid=? AND user_jid=?',[Date.now()-1,group,pn]);
  assert.equal(shouldBlockMutedSender({database,chatId:group,senderJid:lid,senderPhoneJid:null,repositories,identity:{isOwner:()=>false},metadata,socket,message}),false);
  assert.equal(database.get('SELECT 1 FROM muted_users WHERE group_jid=? AND user_jid=?',[group,pn]),undefined);

  const target='628111111111@s.whatsapp.net', owner='628999999999@s.whatsapp.net', bot='628555555555@s.whatsapp.net';
  const sent=[], actions=[];
  let participantResult=[{jid:target,status:200}], inviteCode='fresh-code';
  const participants=[{id:bot,pn:bot,admin:'admin'},{id:target,pn:target,admin:null},{id:owner,pn:owner,admin:'superadmin'},{id:'628444444444@s.whatsapp.net',pn:'628444444444@s.whatsapp.net',admin:null},{id:'628222222222@s.whatsapp.net',pn:'628222222222@s.whatsapp.net',admin:'admin'}];
  const ctx={
    isGroup:true,isOwner:false,chatId:group,senderJid:'628444444444@s.whatsapp.net',senderPhoneJid:'628444444444@s.whatsapp.net',
    config:{ownerNumber:'628999999999'},repositories,
    parsed:{args:['08111111111'],rawArgs:'08111111111'},
    message:{key:{id:'cmd-1'},message:{extendedTextMessage:{contextInfo:{}}}},
    socket:{user:{id:bot,pn:bot},async groupSettingUpdate(jid,mode){actions.push(['setting',mode]);},
      async groupParticipantsUpdate(jid,jids,action){actions.push(['participants',jids,action]);return participantResult;},
      async groupInviteCode(){return inviteCode;},async groupRevokeInvite(){actions.push(['revoke']);},
      async groupUpdateSubject(jid,value){actions.push(['subject',value]);},async groupUpdateDescription(jid,value){actions.push(['description',value]);},
      async updateProfilePicture(jid,buffer){actions.push(['picture',buffer.length]);},
      async sendMessage(jid,payload){sent.push(payload);return {key:{id:'poll-1'}};}},
    capabilities:{async requireAdmin(){return {known:true,isAdmin:true};}},
    async isAdmin(){return true;},async getGroupMetadata(){return {participants};},
    async reply(value){sent.push({text:String(value)});},
    economy:{database},
    media:{async download(){return Buffer.from('mock-image');}},
  };
  const registry=await createCommandRegistry();
  const run=async(name,args,raw)=>{ctx.parsed={args,rawArgs:raw};return registry.resolve(name).execute(ctx);};
  await run('open',[], ''); assert.deepEqual(actions.at(-1),['setting','not_announcement']);
  await run('close',[], ''); assert.deepEqual(actions.at(-1),['setting','announcement']);
  await run('promote',['08111111111'],'08111111111'); assert.equal(actions.at(-1)[2],'promote');
  await run('demote',['08111111111'],'08111111111'); assert.equal(actions.at(-1)[2],'demote');
  await assert.rejects(()=>run('demote',['628999999999'],'628999999999'),/Owner grup/);
  await assert.rejects(()=>run('promote',['628555555555'],'628555555555'),/Bot/);
  participantResult=[{jid:target,status:200}]; await run('add',['08','111','111','111'],'08 111 111 111'); assert.match(sent.at(-1).text,/Berhasil menambahkan/);
  participantResult=[{jid:target,status:403}]; await run('add',['08111111111'],'08111111111'); assert.match(sent.at(-1).text,/Privasi pengguna/); assert.match(sent.at(-1).text,/fresh-code/);
  participantResult=[{jid:target,status:409}]; await run('add',['08111111111'],'08111111111'); assert.match(sent.at(-1).text,/sudah berada/);
  await assert.rejects(()=>run('add',['12'],'12'),/Nomor tidak valid/);
  await run('mute',['08','111','111','111','1m','alasan','uji'],'08 111 111 111 1m alasan uji');
  let muteRow=database.get('SELECT * FROM muted_users WHERE group_jid=? AND user_jid=?',[group,target]);
  assert.ok(muteRow?.expires_at>Date.now()); assert.equal(muteRow.reason,'alasan uji');
  const deleteEvents=[];
  const deleteSocket={user:{id:bot,pn:bot},async sendMessage(jid,payload){deleteEvents.push(payload);}};
  assert.equal(shouldBlockMutedSender({database,chatId:group,senderJid:target,senderPhoneJid:target,repositories,identity:{isOwner:()=>false},metadata:{participants},socket:deleteSocket,message:{key:{id:'muted-msg'}}}),true);
  assert.deepEqual(deleteEvents,[{delete:{id:'muted-msg'}}]);
  await assert.rejects(()=>run('mute',['628222222222'],'628222222222'),/Admin dan Owner/);
  await assert.rejects(()=>run('mute',['628999999999'],'628999999999'),/Admin dan Owner/);
  await assert.rejects(()=>run('mute',['628555555555'],'628555555555'),/self|bot/i);
  await assert.rejects(()=>run('mute',['628444444444'],'628444444444'),/self|bot/i);
  await run('unmute',['08111111111'],'08111111111');
  for (const duration of ['2j','1hr','1d']) { await run('mute',['08111111111',duration],'08111111111 '+duration); const row=database.get('SELECT expires_at FROM muted_users WHERE group_jid=? AND user_jid=?',[group,target]); assert.ok(row.expires_at>Date.now()); await run('unmute',['08111111111'],'08111111111'); }
  assert.equal(database.get('SELECT 1 FROM muted_users WHERE group_jid=? AND user_jid=?',[group,target]),undefined);
  await run('setgc',['name','Nama','Grup'],'name Nama Grup'); assert.deepEqual(actions.at(-1),['subject','Nama Grup']);
  await run('setgc',['desk','Deskripsi'],'desk Deskripsi'); assert.deepEqual(actions.at(-1),['description','Deskripsi']);
  await run('setgc',['desc','Alias'],'desc Alias'); assert.deepEqual(actions.at(-1),['description','Alias']);
  await run('setgc',['desk','-'],'desk -'); assert.deepEqual(actions.at(-1),['description','']);
  await assert.rejects(()=>run('setgc',['name'],'name'),/1–100/);
  await assert.rejects(()=>run('setgc',['unknown'],'unknown'),/Panduan/);
  ctx.message.message.imageMessage={fileLength:5*1024*1024+1};
  await assert.rejects(()=>run('setgc',['pp'],'pp'),/5 MB/);
  ctx.message.message.imageMessage=null;
  await assert.rejects(()=>run('setgc',['pp'],'pp'),/Kirim atau reply gambar/);
  await run('revoke',[],''); assert.ok(actions.some((item)=>item[0]==='revoke')); assert.match(sent.at(-1).text,/fresh-code/);\n  ctx.socket.groupRevokeInvite=async()=>{throw new Error('mock revoke failure');}; await assert.rejects(()=>run('revoke',[] ,''),/WhatsApp belum dapat/);
  await assert.rejects(()=>run('poll',['Pertanyaan','|'],'Pertanyaan |'),/2–12 opsi/);\n  await assert.rejects(()=>run('poll',[],' | A | B'),/Pertanyaan polling/);
  await assert.rejects(()=>run('poll',[],'Pertanyaan | A | A'),/duplikat/);
  await assert.rejects(()=>run('poll',[],'Pertanyaan | A | B | C | D | E | F | G | H | I | J | K | L | M'),/2–12 opsi/);
  await run('poll',[],'Pilih | Satu | Dua'); assert.deepEqual(sent.at(-1),{poll:{name:'Pilih',values:['Satu','Dua'],selectableCount:1}});
  const denied={...ctx,isGroup:false}; await assert.rejects(()=>registry.resolve('open').execute(denied),/hanya dapat digunakan di grup/);
  const nonAdmin={...ctx,isAdmin:async()=>false}; await assert.rejects(()=>registry.resolve('open').execute(nonAdmin),/Hanya admin grup/);
  const noBotAdmin={...ctx,capabilities:{async requireAdmin(){return {known:false,isAdmin:false};}},getGroupMetadata:async()=>({participants:[]})};
  await assert.rejects(()=>registry.resolve('open').execute(noBotAdmin),/Bot harus menjadi admin/);
  const visible=registry.all({includeHidden:false});
  assert.equal(visible.length,145,'Total Command must be exactly 145.');
  const expected=['add','close','demote','mute','open','poll','promote','revoke','setgc','unmute'];
  const actual=visible.filter((item)=>item.category==='admin'&&expected.includes(item.name)).map((item)=>item.name).sort();
  assert.deepEqual(actual,expected);
  assert.equal(new Set(visible.map((item)=>item.name)).size,145);
  console.log('Stage 4 admin group smoke: migration, canonical identity, mute gate, expiry, command registry 145 PASS.');
} finally {
  await database?.close?.();
  await rm(root,{recursive:true,force:true});
}
