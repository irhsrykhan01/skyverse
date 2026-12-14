import fs from 'node:fs';
import {
  generateWAMessageFromContent,
  isJidGroup,
  prepareWAMessageMedia,
  proto,
} from '@whiskeysockets/baileys';
import { getMenuCategoryLabel, orderMenuCategories, resolveMenuCategory } from '../../core/menu-categories.js';
import { createRichMessage, sendRichMessage } from './rich.js';

const SUPPORT_URL = 'https://saweria.co/skyverse';

function buildBizNode() {
  const privacyModeTs = (Math.floor(Date.now() / 1000) - 77980457).toString();
  return {
    tag: 'biz',
    attrs: { actual_actors: '2', host_storage: '2', privacy_mode_ts: privacyModeTs },
    content: [
      { tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] },
      { tag: 'quality_control', attrs: { source_type: 'third_party' } },
    ],
  };
}

function button(name, params) {
  return proto.Message.InteractiveMessage.NativeFlowMessage.NativeFlowButton.create({
    name,
    buttonParamsJson: JSON.stringify(params),
  });
}

async function sendInteractive(socket, jid, { title, body, footer, buttons, imageMessage = null }) {
  if (!socket?.user?.id) throw new Error('WhatsApp socket belum siap.');

  const header = proto.Message.InteractiveMessage.Header.create({
    title,
    subtitle: 'SkyLabs • SkyVerse',
    hasMediaAttachment: Boolean(imageMessage),
    ...(imageMessage ? { imageMessage } : {}),
  });

  const interactiveMessage = proto.Message.InteractiveMessage.create({
    header,
    body: proto.Message.InteractiveMessage.Body.create({ text: body }),
    footer: proto.Message.InteractiveMessage.Footer.create({ text: footer }),
    nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
      buttons,
      messageParamsJson: '{}',
      messageVersion: 1,
    }),
  });

  const waMessage = generateWAMessageFromContent(jid, {
    viewOnceMessage: {
      message: {
        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
        interactiveMessage,
      },
    },
  }, { userJid: socket.user.id });

  const bizNode = buildBizNode();
  const additionalNodes = isJidGroup(jid)
    ? [bizNode]
    : [{ tag: 'bot', attrs: { biz_bot: '1' } }, bizNode];

  await socket.relayMessage(jid, waMessage.message, {
    messageId: waMessage.key.id,
    additionalNodes,
  });
  return waMessage.key;
}

function readMenuBanner() {
  const bannerPath = new URL('../../../assets/link-preview/skylabs-banner.jpg.b64', import.meta.url);
  const encodedBanner = fs.readFileSync(bannerPath, 'utf8').replace(/\s+/g, '');
  const banner = Buffer.from(encodedBanner, 'base64');

  if (!banner.length) {
    throw new Error('Banner SkyLabs kosong atau gagal dibaca.');
  }

  return banner;
}

async function prepareMenuBanner(socket) {
  if (typeof socket.waUploadToServer !== 'function') {
    throw new Error('Uploader media WhatsApp belum siap untuk banner menu.');
  }

  const prepared = await prepareWAMessageMedia(
    { image: readMenuBanner() },
    { upload: socket.waUploadToServer },
  );

  if (!prepared?.imageMessage) {
    throw new Error('Gagal menyiapkan banner SkyLabs sebagai media pesan.');
  }

  return prepared.imageMessage;
}

export async function sendA2UIMenu(socket, jid, { config, registry, chatType = 'group', permissionLevel = 'user', body = null }) {
  const groups = new Map();
  for (const command of registry.availableForChat(chatType, permissionLevel)) {
    if (!groups.has(command.category)) groups.set(command.category, []);
    groups.get(command.category).push(command);
  }
  const ordered = orderMenuCategories(groups);

  const rows = ordered.map(([category, commands]) => ({
    header: getMenuCategoryLabel(category),
    title: getMenuCategoryLabel(category) + ' Menu',
    description: commands.length + ' command' + (commands.length === 1 ? '' : 's') + ' tersedia',
    id: config.prefix + 'categorymenu ' + category,
  }));

  const buttons = [
    button('single_select', {
      title: 'Pilih Kategori',
      sections: Array.from({ length: Math.ceil(rows.length / 10) }, (_, index) => ({ title: index === 0 ? 'SkyVerse Menu' : 'SkyVerse Menu • Lanjutan', rows: rows.slice(index * 10, (index + 1) * 10) })),
    }),
    button('cta_url', {
      display_text: 'Support SkyVerse',
      url: SUPPORT_URL,
      merchant_url: SUPPORT_URL,
    }),
  ];

  const imageMessage = await prepareMenuBanner(socket);

  return sendInteractive(socket, jid, {
    title: config.botName || 'SKYVERSE BOT',
    body: body ?? ('SkyVerse Online\nPrefix: ' + config.prefix + '\nCommands: ' + registry.availableForChat(chatType, permissionLevel).length + '\n\nPilih kategori untuk melihat command yang tersedia.'),
    footer: 'SkyLabs • SkyVerse',
    buttons,
    imageMessage,
  });
}

export async function sendA2UICategoryMenu(socket, jid, { config, registry, chatType = 'group', permissionLevel = 'user', category, page = 1 }) {
  const normalizedCategory = resolveMenuCategory(category);
  const groups = new Map();
  for (const command of registry.availableForChat(chatType, permissionLevel)) {
    if (!groups.has(command.category)) groups.set(command.category, []);
    groups.get(command.category).push(command);
  }
  const commands = normalizedCategory ? groups.get(normalizedCategory) ?? [] : [];
  if (!commands.length) throw new Error('Kategori tidak ditemukan: ' + category);

  const pageSize = 8;
  const totalPages = Math.max(1, Math.ceil(commands.length / pageSize));
  const currentPage = Math.max(1, Math.min(totalPages, Number.parseInt(page, 10) || 1));
  const start = (currentPage - 1) * pageSize;
  const label = getMenuCategoryLabel(normalizedCategory);
  const rows = commands.slice(start, start + pageSize).map((item) => ({
    header: item.aliases?.[0] ? config.prefix + item.aliases[0] : config.prefix + item.name,
    title: config.prefix + item.name,
    description: item.description,
    id: config.prefix + item.name,
  }));
  rows.push({
    header: 'Menu utama',
    title: 'Kembali ke Menu',
    description: 'Buka menu utama SkyVerse.',
    id: config.prefix + 'menu',
  });
  const buttons = [
    button('single_select', { title: label + ' Commands', sections: [{ title: label + ' Menu • ' + currentPage + '/' + totalPages, rows }] }),
  ];
  if (currentPage > 1) buttons.push(button('quick_reply', {
    display_text: '‹ Sebelumnya',
    id: config.prefix + 'categorymenu ' + normalizedCategory + ' ' + (currentPage - 1),
  }));
  if (currentPage < totalPages) buttons.push(button('quick_reply', {
    display_text: 'Berikutnya ›',
    id: config.prefix + 'categorymenu ' + normalizedCategory + ' ' + (currentPage + 1),
  }));

  return sendInteractive(socket, jid, {
    title: label + ' Menu',
    body: 'SkyVerse • ' + label + '\n' + commands.length + ' command tersedia.\nHalaman ' + currentPage + ' dari ' + totalPages + '.\n\nPilih command yang ingin dijalankan.',
    footer: 'SkyLabs • SkyVerse',
    buttons,
  });
}
export async function sendA2UITest(socket, jid) {
  return sendInteractive(socket, jid, {
    title: 'SkyVerse A2UI Test',
    body: 'Interactive message test untuk SkyVerse. Coba tombol dan pilihan di bawah.',
    footer: 'SkyLabs • SkyVerse',
    buttons: [
      button('quick_reply', { display_text: 'Tes Quick Reply', id: 'skyverse_a2ui_quick_reply' }),
      button('single_select', {
        title: 'Pilih Fitur',
        sections: [{ title: 'SkyVerse A2UI', rows: [
          { header: 'General Menu', title: 'Menu SkyVerse', description: 'Buka menu utama SkyVerse', id: '.menu' },
          { header: 'System', title: 'Bot Info', description: 'Lihat informasi bot', id: '.info' },
        ] }],
      }),
      button('cta_url', { display_text: 'Support SkyVerse', url: SUPPORT_URL, merchant_url: SUPPORT_URL }),
    ],
  });
}




function buildTicTacToeHtml() {
  return String.raw`<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="color-scheme" content="dark">
<title>TIC TAC TOE · VS AI</title>
<style>
:root{color-scheme:dark;--bg:#0b0a18;--panel:#15132a;--panel2:#1b1835;--line:#302b52;--muted:#a6a0c4;--text:#f7f4ff;--purple:#a78bfa;--purple2:#7c3aed;--cyan:#67e8f9;--coral:#fb9a9a;--green:#86efac}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;width:100%;min-height:100%;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
body{padding:14px;overflow-x:hidden}
.app{width:100%;max-width:520px;margin:0 auto}
.topline{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:15px}
.eyebrow{font-size:10px;font-weight:800;letter-spacing:1.45px;color:#b9b1df}
.badge{font-size:10px;font-weight:800;letter-spacing:1px;padding:6px 10px;border:1px solid #55428e;background:#251d42;color:#d9c8ff;border-radius:999px}
h1{font-size:clamp(27px,8vw,36px);line-height:1.05;letter-spacing:-1.1px;margin:0;font-weight:900}
.subtitle{font-size:12px;color:var(--muted);margin:8px 0 17px}
.scores{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:13px}
.score{background:linear-gradient(145deg,var(--panel2),var(--panel));border:1px solid var(--line);border-radius:14px;padding:11px 8px;text-align:center;min-width:0}
.score-label{font-size:9px;font-weight:800;letter-spacing:1.2px;color:var(--muted)}
.score-value{font-size:24px;line-height:1.2;font-weight:900;margin-top:3px;font-variant-numeric:tabular-nums}
.score.you .score-value{color:var(--purple)}.score.draw .score-value{color:#e4d7ff}.score.cpu .score-value{color:var(--cyan)}
.status{min-height:48px;display:flex;align-items:center;justify-content:center;text-align:center;padding:11px 12px;margin-bottom:12px;border:1px solid #3c3268;border-radius:13px;background:#19152f;color:#e9ddff;font-size:12px;font-weight:750}
.board{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;padding:10px;border-radius:18px;border:1px solid #30284f;background:#100e20;box-shadow:0 12px 30px #05040d66}
.cell{aspect-ratio:1/1;min-width:0;border:1px solid #393257;border-radius:13px;background:linear-gradient(145deg,#211c3d,#17142c);color:var(--text);font-size:clamp(36px,12vw,54px);font-weight:900;display:flex;align-items:center;justify-content:center;transition:transform .12s ease,background .15s ease,border-color .15s ease;touch-action:manipulation}
.cell:active:not(:disabled){transform:scale(.96)}
.cell:disabled{opacity:1}
.cell.x{color:var(--purple);text-shadow:0 0 20px #a78bfa55}
.cell.o{color:var(--cyan);text-shadow:0 0 20px #67e8f955}
.cell.winner{border-color:#bba2ff;background:linear-gradient(145deg,#493578,#282044);box-shadow:inset 0 0 0 1px #c4b5fd66,0 0 18px #8b5cf644}
.section-label{font-size:9px;letter-spacing:1.35px;font-weight:850;color:var(--muted);margin:17px 0 8px}
.levels{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}
.level{border:1px solid var(--line);border-radius:999px;padding:10px 5px;background:#17142b;color:#c7c0df;font-size:11px;font-weight:800;white-space:nowrap}
.level.active{border-color:#9b7af1;background:#322457;color:#f0e8ff;box-shadow:inset 0 0 0 1px #a78bfa44}
.actions{display:grid;grid-template-columns:1.15fr 1fr;gap:8px;margin-top:17px}
.action{min-height:44px;border:1px solid var(--line);border-radius:12px;padding:10px 7px;font-size:10px;font-weight:900;letter-spacing:.35px;color:#e9e4f8;background:#1a1730}
.action.primary{border-color:#9a78f1;background:linear-gradient(135deg,#9b75f2,#7042cf);color:#fff;box-shadow:0 7px 18px #7042cf35}
.action:active,.level:active{transform:scale(.98)}
.footer{font-size:10px;line-height:1.55;color:#928baF;text-align:center;margin:14px 4px 2px}
@media(min-width:420px){body{padding:18px}.board{gap:10px;padding:12px}.cell{border-radius:15px}}
</style>
</head>
<body>
<main class="app">
  <div class="topline"><span class="eyebrow">SKYVERSE ARCADE · 01</span><span class="badge">VS CPU</span></div>
  <h1>TIC TAC TOE</h1>
  <p class="subtitle">Kamu = X · kamu jalan pertama; CPU = O.</p>
  <section class="scores" aria-label="Skor permainan">
    <div class="score you"><div class="score-label">KAMU</div><div class="score-value" id="score-you">0</div></div>
    <div class="score draw"><div class="score-label">SERI</div><div class="score-value" id="score-draw">0</div></div>
    <div class="score cpu"><div class="score-label">CPU</div><div class="score-value" id="score-cpu">0</div></div>
  </section>
  <div class="status" id="status" role="status" aria-live="polite">Giliranmu sebagai X — pilih kotak.</div>
  <section class="board" id="board" aria-label="Papan Tic Tac Toe">
    <button class="cell" type="button" data-cell="0" aria-label="Kotak 1"></button>
    <button class="cell" type="button" data-cell="1" aria-label="Kotak 2"></button>
    <button class="cell" type="button" data-cell="2" aria-label="Kotak 3"></button>
    <button class="cell" type="button" data-cell="3" aria-label="Kotak 4"></button>
    <button class="cell" type="button" data-cell="4" aria-label="Kotak 5"></button>
    <button class="cell" type="button" data-cell="5" aria-label="Kotak 6"></button>
    <button class="cell" type="button" data-cell="6" aria-label="Kotak 7"></button>
    <button class="cell" type="button" data-cell="7" aria-label="Kotak 8"></button>
    <button class="cell" type="button" data-cell="8" aria-label="Kotak 9"></button>
  </section>
  <div class="section-label">TINGKAT CPU</div>
  <div class="levels">
    <button class="level" type="button" data-level="easy" aria-pressed="false">Santai</button>
    <button class="level active" type="button" data-level="clever" aria-pressed="true">Cerdik</button>
    <button class="level" type="button" data-level="perfect" aria-pressed="false">Tak terkalahkan</button>
  </div>
  <div class="actions">
    <button class="action primary" type="button" id="new-round">RONDE BARU</button>
    <button class="action" type="button" id="reset-score">RESET SKOR</button>
  </div>
  <p class="footer">Cerdik akan mencari ancaman dan blok. Tak terkalahkan memakai minimax—hasil terbaikmu adalah seri.</p>
</main>
<script>
(function(){
  'use strict';
  var lines=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  var board=Array(9).fill('');
  var scores={you:0,draw:0,cpu:0};
  var level='clever';
  var busy=false;
  var finished=false;
  var winningLine=[];
  var cpuTimer=null;
  var cells=Array.from(document.querySelectorAll('[data-cell]'));
  var statusNode=document.getElementById('status');

  function resultFor(state){
    for(var i=0;i<lines.length;i++){
      var line=lines[i],a=line[0],b=line[1],c=line[2];
      if(state[a]&&state[a]===state[b]&&state[a]===state[c]) return {winner:state[a],line:line};
    }
    return state.every(Boolean)?{winner:'draw',line:[]}:null;
  }
  function freeCells(state){var out=[];for(var i=0;i<9;i++)if(!state[i])out.push(i);return out;}
  function render(){
    cells.forEach(function(cell,index){
      var mark=board[index];
      cell.textContent=mark;
      cell.classList.toggle('x',mark==='X');
      cell.classList.toggle('o',mark==='O');
      cell.classList.toggle('winner',winningLine.indexOf(index)!==-1);
      cell.disabled=Boolean(mark)||busy||finished;
      cell.setAttribute('aria-label','Kotak '+(index+1)+(mark?' berisi '+mark:' kosong'));
    });
    document.getElementById('score-you').textContent=String(scores.you);
    document.getElementById('score-draw').textContent=String(scores.draw);
    document.getElementById('score-cpu').textContent=String(scores.cpu);
    document.querySelectorAll('[data-level]').forEach(function(button){
      var active=button.getAttribute('data-level')===level;
      button.classList.toggle('active',active);
      button.setAttribute('aria-pressed',active?'true':'false');
    });
  }
  function finishRound(){
    var result=resultFor(board);
    if(!result)return false;
    finished=true;busy=false;winningLine=result.line;
    if(result.winner==='X'){scores.you++;statusNode.textContent='Kamu menang!';}
    else if(result.winner==='O'){scores.cpu++;statusNode.textContent='CPU menang!';}
    else{scores.draw++;statusNode.textContent='Hasil seri!';}
    render();return true;
  }
  function randomMove(state){var choices=freeCells(state);return choices[Math.floor(Math.random()*choices.length)];}
  function immediateMove(state,mark){
    var choices=freeCells(state);
    for(var i=0;i<choices.length;i++){
      var pos=choices[i];state[pos]=mark;
      var result=resultFor(state);state[pos]='';
      if(result&&result.winner===mark)return pos;
    }
    return null;
  }
  function cleverMove(){
    var win=immediateMove(board,'O');if(win!==null)return win;
    var block=immediateMove(board,'X');if(block!==null)return block;
    if(!board[4])return 4;
    var corners=[0,2,6,8].filter(function(pos){return !board[pos];});
    if(corners.length)return corners[Math.floor(Math.random()*corners.length)];
    return randomMove(board);
  }
  function minimax(state,isMax,depth){
    var result=resultFor(state);
    if(result){if(result.winner==='O')return 10-depth;if(result.winner==='X')return depth-10;return 0;}
    var choices=freeCells(state);
    var best=isMax?-Infinity:Infinity;
    for(var i=0;i<choices.length;i++){
      state[choices[i]]=isMax?'O':'X';
      var score=minimax(state,!isMax,depth+1);
      state[choices[i]]='';
      best=isMax?Math.max(best,score):Math.min(best,score);
    }
    return best;
  }
  function perfectMove(){
    var choices=freeCells(board),best=-Infinity,bestMoves=[];
    for(var i=0;i<choices.length;i++){
      var pos=choices[i];board[pos]='O';
      var score=minimax(board,false,1);board[pos]='';
      if(score>best){best=score;bestMoves=[pos];}
      else if(score===best)bestMoves.push(pos);
    }
    return bestMoves[Math.floor(Math.random()*bestMoves.length)];
  }
  function chooseCpuMove(){
    if(level==='easy')return randomMove(board);
    if(level==='perfect')return perfectMove();
    return cleverMove();
  }
  function playCpu(){
    cpuTimer=null;
    if(finished||!busy)return;
    var pos=chooseCpuMove();
    if(pos===undefined||pos===null){finishRound();return;}
    board[pos]='O';
    if(!finishRound()){
      busy=false;statusNode.textContent='Giliranmu sebagai X — pilih kotak.';render();
    }
  }
  function playHuman(index){
    if(busy||finished||board[index])return;
    board[index]='X';
    if(finishRound())return;
    busy=true;statusNode.textContent='CPU sedang berpikir...';render();
    cpuTimer=window.setTimeout(playCpu,300);
  }
  function newRound(){
    if(cpuTimer!==null){window.clearTimeout(cpuTimer);cpuTimer=null;}
    board=Array(9).fill('');busy=false;finished=false;winningLine=[];
    statusNode.textContent='Giliranmu sebagai X — pilih kotak.';
    render();
  }
  cells.forEach(function(cell){cell.addEventListener('click',function(){playHuman(Number(cell.getAttribute('data-cell')));});});
  document.querySelectorAll('[data-level]').forEach(function(button){
    button.addEventListener('click',function(){
      level=button.getAttribute('data-level');render();
    });
  });
  document.getElementById('new-round').addEventListener('click',newRound);
  document.getElementById('reset-score').addEventListener('click',function(){
    scores={you:0,draw:0,cpu:0};newRound();
  });
  render();
})();
</script>
</body>
</html>`;
}

export async function sendA2UITicTacToe(socket, jid) {
  const htmlPayload = buildTicTacToeHtml();
  const richMessage = createRichMessage({
    htmlPayload,
    text: 'TIC TAC TOE · VS AI\nKamu bermain sebagai X melawan CPU O. Buka kartu untuk mulai bermain.',
  });
  return sendRichMessage(socket, jid, richMessage, {
    title: 'ⓘ TIC TAC TOE · VS AI',
    footer: 'SKYVERSE ARCADE',
  });
}

export async function sendA2UISoundStickerChoice(socket, jid, { prefix = '.', token }) {
  if (!/^[a-f0-9]{16,64}$/i.test(String(token ?? ''))) {
    throw new Error('Token pilihan sound sticker tidak valid.');
  }
  return sendInteractive(socket, jid, {
    title: 'Sound Sticker',
    body: 'Video kamu memiliki audio. Mau dibuat menjadi stiker yang bisa diputar suaranya?',
    footer: 'SkyLabs • SkyVerse',
    buttons: [
      button('quick_reply', {
        display_text: 'Iya, buat yang bersuara',
        id: prefix + 'sticker confirm ' + token,
      }),
      button('quick_reply', {
        display_text: 'Tidak, stiker biasa saja',
        id: prefix + 'sticker cancel ' + token,
      }),
    ],
  });
}
