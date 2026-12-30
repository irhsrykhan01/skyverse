import { runMigrations } from '../database/migrations.js';
import { canonicalPhoneJid } from './bans.js';
import { markBotInitiatedDelete } from '../utils/bot-delete-tracker.js';

export function migrateMuteSchema(database) {
  return runMigrations(database,[{id:'security.muted-users.v1',up(db){
    db.exec('CREATE TABLE IF NOT EXISTS muted_users (group_jid TEXT NOT NULL, user_jid TEXT NOT NULL, muted_by TEXT, reason TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, PRIMARY KEY (group_jid,user_jid))');
    db.exec('CREATE INDEX IF NOT EXISTS idx_muted_users_expires_at ON muted_users(expires_at)');
  }}]);
}
function tableExists(database) {
  try { return Boolean(database?.get?.("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='muted_users'")); } catch { return false; }
}
export function shouldBlockMutedSender({database,chatId,senderJid,senderPhoneJid,repositories,identity,metadata,socket,message}) {
  try {
    if(!chatId?.endsWith('@g.us')||message?.key?.fromMe||!Array.isArray(metadata?.participants)||!database||typeof database.get!=='function'||!tableExists(database)) return false;
    const jid=canonicalPhoneJid(senderPhoneJid??senderJid,repositories);
    if(!jid||identity?.isOwner?.(senderPhoneJid??jid)) return false;
    const participants=Array.isArray(metadata?.participants)?metadata.participants:[];
    const senderAliases=[senderJid,senderPhoneJid].filter(Boolean).map((value)=>canonicalPhoneJid(value,repositories)).filter(Boolean);
    if(participants.some((participant)=>participant?.admin&&[participant?.id,participant?.pn].some((value)=>senderAliases.includes(canonicalPhoneJid(value,repositories))))) return false;
    const record=database.get('SELECT expires_at FROM muted_users WHERE group_jid=? AND user_jid=?',[chatId,jid]);
    if(!record) return false;
    if(record.expires_at!==null&&Number(record.expires_at)<=Date.now()) {
      try { database.run?.('DELETE FROM muted_users WHERE group_jid=? AND user_jid=?',[chatId,jid]); } catch {}
      return false;
    }
    const botAliases=[socket?.user?.id,socket?.user?.pn,socket?.user?.lid].map((value)=>canonicalPhoneJid(value,repositories)).filter(Boolean);
    const botIsAdmin=participants.some((participant)=>participant?.admin&&[participant?.id,participant?.pn].some((value)=>botAliases.includes(canonicalPhoneJid(value,repositories))));
    if(botIsAdmin) {
      const key=message?.key;
      if(key?.id) markBotInitiatedDelete(chatId,key.id);
      Promise.resolve(socket.sendMessage?.(chatId,{delete:key})).catch(()=>{});
    }
    return true;
  } catch { return false; }
}
