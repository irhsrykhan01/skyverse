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

export async function sendA2UIMenu(socket, jid, { config, registry, chatType = 'group', permissionLevel = 'user', isPremium = false, body = null }) {
  const groups = new Map();
  for (const command of registry.availableForChat(chatType, permissionLevel, { isPremium })) {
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
    body: body ?? ('SkyVerse Online\nPrefix: ' + config.prefix + '\nCommands: ' + registry.availableForChat(chatType, permissionLevel, { isPremium }).length + '\n\nPilih kategori untuk melihat command yang tersedia.'),
    footer: 'SkyLabs • SkyVerse',
    buttons,
    imageMessage,
  });
}

export async function sendA2UICategoryMenu(socket, jid, { config, registry, chatType = 'group', permissionLevel = 'user', isPremium = false, category, page = 1 }) {
  const normalizedCategory = resolveMenuCategory(category);
  const groups = new Map();
  for (const command of registry.availableForChat(chatType, permissionLevel, { isPremium })) {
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
  return "<!DOCTYPE html>\n<html lang=\"id\">\n<head>\n<meta charset=\"UTF-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no\">\n<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\">\n<meta name=\"color-scheme\" content=\"dark\">\n<title>Grid — Tic Tac Toe</title>\n<style>\n:root{\n  color-scheme:dark;\n  --page:#101218;--surface:#191d26;--surface-raised:#202631;--surface-soft:#252c38;\n  --line:#343d4b;--line-strong:#485363;--ink:#f3f5f7;--muted:#9ba5b3;\n  --accent:#c5f36a;--accent-ink:#18200d;--x:#c5f36a;--o:#8bc8ff;\n  --danger:#ff9b91;--radius:18px;\n}\n*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}\nhtml,body{margin:0;min-height:100%;width:100%;background:var(--page);color:var(--ink);font-family:Inter,ui-sans-serif,system-ui,-apple-system,\"Segoe UI\",sans-serif}\nbody{padding:18px 15px 20px;overflow-x:hidden}\nbutton{font:inherit}\nbutton:focus-visible{outline:3px solid var(--accent);outline-offset:3px}\n.shell{width:100%;max-width:460px;margin:0 auto}\n.masthead{display:flex;align-items:center;justify-content:space-between;padding:2px 1px 18px;border-bottom:1px solid #2b313c}\n.brand{display:flex;align-items:center;gap:10px}\n.brand-mark{width:31px;height:31px;display:grid;grid-template-columns:1fr 1fr;gap:3px;padding:5px;border:1px solid #58634b;border-radius:9px;background:#222a1c}\n.brand-mark i{display:block;border-radius:2px;background:var(--accent)}\n.brand-mark i:nth-child(2),.brand-mark i:nth-child(3){opacity:.28}\n.brand-name{font-size:12px;font-weight:850;letter-spacing:1.7px}\n.brand-sub{display:block;margin-top:2px;font-size:9px;font-weight:650;letter-spacing:1.15px;color:var(--muted)}\n.live-tag{display:flex;align-items:center;gap:7px;padding:7px 10px;border:1px solid #3d4930;border-radius:999px;color:#d8efa9;font-size:9px;font-weight:800;letter-spacing:1.1px}\n.live-dot{width:6px;height:6px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 3px #c5f32618}\n.intro{padding:23px 1px 17px}\n.kicker{margin:0 0 8px;color:var(--accent);font-size:9px;font-weight:850;letter-spacing:1.65px;text-transform:uppercase}\nh1{margin:0;font-size:clamp(29px,8vw,38px);line-height:.98;letter-spacing:-1.7px;font-weight:850}\n.lede{max-width:310px;margin:10px 0 0;color:var(--muted);font-size:12px;line-height:1.55}\n.scoreboard{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:0 0 12px}\n.score-card{position:relative;min-width:0;padding:11px 12px 10px;border:1px solid var(--line);border-radius:13px;background:var(--surface)}\n.score-card.is-you{border-color:#596b3c;background:#20271b}\n.score-label{display:flex;align-items:center;gap:6px;color:var(--muted);font-size:9px;font-weight:850;letter-spacing:1.05px}\n.score-symbol{font-size:12px;font-weight:900}\n.is-you .score-symbol,.is-you .score-value{color:var(--x)}\n.is-draw .score-symbol{color:#c4cbd4}\n.is-cpu .score-symbol,.is-cpu .score-value{color:var(--o)}\n.score-value{display:block;margin-top:5px;font-size:25px;line-height:1;font-weight:850;letter-spacing:-.8px;font-variant-numeric:tabular-nums}\n.game-panel{padding:13px;border:1px solid var(--line);border-radius:17px;background:var(--surface);box-shadow:0 12px 30px #00000020}\n.panel-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 1px 11px}\n.turn-copy{min-width:0}\n.turn-label{display:block;color:var(--muted);font-size:9px;font-weight:800;letter-spacing:1.15px}\n.status{display:block;margin-top:3px;font-size:12px;font-weight:750;line-height:1.35}\n.round-count{flex:0 0 auto;padding:6px 8px;border:1px solid var(--line);border-radius:7px;color:#b8c1cd;font-size:9px;font-weight:800;letter-spacing:.7px;font-variant-numeric:tabular-nums}\n.board{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;padding:8px;border:1px solid #303946;border-radius:13px;background:#12161d}\n.cell{position:relative;display:grid;place-items:center;aspect-ratio:1/1;min-width:0;border:1px solid #37414e;border-radius:9px;background:#1d232d;color:var(--ink);font-size:clamp(38px,12vw,52px);font-weight:800;line-height:1;cursor:pointer;transition:background .14s ease,border-color .14s ease,transform .14s ease}\n.cell:enabled:active{transform:scale(.96)}\n.cell:enabled:hover{border-color:#697787;background:#252d39}\n.cell:disabled{cursor:default;opacity:1}\n.cell.x{color:var(--x)}\n.cell.o{color:var(--o)}\n.cell.winner{border-color:var(--accent);background:#303b23;box-shadow:inset 0 0 0 1px #c5f36a55}\n.cell.winner.x{color:var(--accent)}\n.cell.winner.o{border-color:#8bc8ff;background:#1f3445;box-shadow:inset 0 0 0 1px #8bc8ff55}\n.cell .mark{display:block;animation:mark-in .16s ease-out}\n@keyframes mark-in{from{opacity:0;transform:scale(.7)}to{opacity:1;transform:scale(1)}}\n.difficulty{margin-top:17px}\n.section-heading{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:8px}\n.section-title{font-size:9px;font-weight:850;letter-spacing:1.2px;color:#d7dce3}\n.section-note{font-size:9px;color:var(--muted)}\n.levels{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}\n.level{min-height:38px;padding:8px 4px;border:1px solid var(--line);border-radius:9px;background:#1b2029;color:#c0c8d2;font-size:10px;font-weight:750;cursor:pointer;transition:background .14s ease,border-color .14s ease,color .14s ease}\n.level.active{border-color:#71894b;background:#2a351f;color:#e3f7bf;box-shadow:inset 0 0 0 1px #c5f36a24}\n.level:active{transform:scale(.98)}\n.level-description{min-height:28px;margin:8px 1px 0;color:var(--muted);font-size:10px;line-height:1.45}\n.actions{display:grid;grid-template-columns:1.15fr 1fr;gap:8px;margin-top:15px}\n.action{min-height:42px;padding:10px 8px;border:1px solid var(--line-strong);border-radius:10px;background:#242b36;color:#e7ebf0;font-size:9px;font-weight:850;letter-spacing:.8px;cursor:pointer;transition:transform .14s ease,background .14s ease}\n.action:active{transform:translateY(1px)}\n.action.primary{border-color:var(--accent);background:var(--accent);color:var(--accent-ink)}\n.action.primary:hover{background:#d2f78b}\n.footnote{display:flex;align-items:flex-start;gap:8px;margin:13px 3px 0;color:#87919e;font-size:9px;line-height:1.55}\n.footnote-mark{flex:0 0 auto;color:var(--accent);font-weight:900}\n@media(min-width:420px){body{padding:22px 18px}.game-panel{padding:15px}.board{gap:8px;padding:9px}.cell{border-radius:10px}}\n@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;scroll-behavior:auto!important;transition-duration:.01ms!important}}\n</style>\n</head>\n<body>\n<main class=\"shell\">\n  <header class=\"masthead\">\n    <div class=\"brand\">\n      <span class=\"brand-mark\" aria-hidden=\"true\"><i></i><i></i><i></i><i></i></span>\n      <span><span class=\"brand-name\">SKYVERSE</span><span class=\"brand-sub\">ARCADE / GAME 001</span></span>\n    </div>\n    <span class=\"live-tag\"><i class=\"live-dot\" aria-hidden=\"true\"></i> VS COMPUTER</span>\n  </header>\n\n  <section class=\"intro\">\n    <p class=\"kicker\">A little strategy goes a long way</p>\n    <h1>Tic Tac Toe<span style=\"color:var(--accent)\">.</span></h1>\n    <p class=\"lede\">Tiga tanda berderet untuk menang. Kamu bermain sebagai X dan mendapat giliran pertama.</p>\n  </section>\n\n  <section class=\"scoreboard\" aria-label=\"Skor pertandingan\">\n    <div class=\"score-card is-you\">\n      <span class=\"score-label\"><span class=\"score-symbol\">×</span> KAMU</span>\n      <strong class=\"score-value\" id=\"score-you\">0</strong>\n    </div>\n    <div class=\"score-card is-draw\">\n      <span class=\"score-label\"><span class=\"score-symbol\">＝</span> SERI</span>\n      <strong class=\"score-value\" id=\"score-draw\">0</strong>\n    </div>\n    <div class=\"score-card is-cpu\">\n      <span class=\"score-label\"><span class=\"score-symbol\">○</span> CPU</span>\n      <strong class=\"score-value\" id=\"score-cpu\">0</strong>\n    </div>\n  </section>\n\n  <section class=\"game-panel\" aria-label=\"Permainan Tic Tac Toe\">\n    <div class=\"panel-head\">\n      <div class=\"turn-copy\">\n        <span class=\"turn-label\">STATUS PERTANDINGAN</span>\n        <span class=\"status\" id=\"status\" role=\"status\" aria-live=\"polite\">Giliranmu — pilih satu kotak.</span>\n      </div>\n      <span class=\"round-count\" id=\"move-count\">0 / 9 LANGKAH</span>\n    </div>\n\n    <div class=\"board\" id=\"board\" role=\"group\" aria-label=\"Papan permainan tiga kali tiga\">\n      <button class=\"cell\" type=\"button\" data-cell=\"0\" aria-label=\"Kotak 1, kosong\"></button>\n      <button class=\"cell\" type=\"button\" data-cell=\"1\" aria-label=\"Kotak 2, kosong\"></button>\n      <button class=\"cell\" type=\"button\" data-cell=\"2\" aria-label=\"Kotak 3, kosong\"></button>\n      <button class=\"cell\" type=\"button\" data-cell=\"3\" aria-label=\"Kotak 4, kosong\"></button>\n      <button class=\"cell\" type=\"button\" data-cell=\"4\" aria-label=\"Kotak 5, kosong\"></button>\n      <button class=\"cell\" type=\"button\" data-cell=\"5\" aria-label=\"Kotak 6, kosong\"></button>\n      <button class=\"cell\" type=\"button\" data-cell=\"6\" aria-label=\"Kotak 7, kosong\"></button>\n      <button class=\"cell\" type=\"button\" data-cell=\"7\" aria-label=\"Kotak 8, kosong\"></button>\n      <button class=\"cell\" type=\"button\" data-cell=\"8\" aria-label=\"Kotak 9, kosong\"></button>\n    </div>\n\n    <div class=\"difficulty\">\n      <div class=\"section-heading\">\n        <span class=\"section-title\">TINGKAT KESULITAN</span>\n        <span class=\"section-note\">Bisa diganti kapan saja</span>\n      </div>\n      <div class=\"levels\" role=\"group\" aria-label=\"Pilih tingkat kesulitan AI\">\n        <button class=\"level\" type=\"button\" data-level=\"easy\" aria-pressed=\"false\">Santai</button>\n        <button class=\"level active\" type=\"button\" data-level=\"clever\" aria-pressed=\"true\">Cerdik</button>\n        <button class=\"level\" type=\"button\" data-level=\"perfect\" aria-pressed=\"false\">Sempurna</button>\n      </div>\n      <p class=\"level-description\" id=\"level-description\">CPU mencari peluang menang, memblokir ancaman, lalu memilih posisi strategis.</p>\n    </div>\n\n    <div class=\"actions\">\n      <button class=\"action primary\" type=\"button\" id=\"new-round\">↻ &nbsp; RONDE BARU</button>\n      <button class=\"action\" type=\"button\" id=\"reset-score\">RESET SKOR</button>\n    </div>\n  </section>\n\n  <p class=\"footnote\"><span class=\"footnote-mark\">✳</span><span>Mode Sempurna menggunakan algoritma minimax. CPU tidak akan kalah jika bermain dari posisi awal yang setara.</span></p>\n</main>\n\n<script>\n(function(){\n  'use strict';\n  var lines=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];\n  var descriptions={\n    easy:'CPU memilih kotak kosong secara acak. Cocok untuk pemanasan.',\n    clever:'CPU mencari peluang menang, memblokir ancaman, lalu memilih posisi strategis.',\n    perfect:'CPU menghitung kemungkinan langkah dengan minimax. Hasil terbaikmu adalah seri.'\n  };\n  var board=Array(9).fill('');\n  var scores={you:0,draw:0,cpu:0};\n  var level='clever',busy=false,finished=false,winningLine=[],cpuTimer=null;\n  var cells=Array.from(document.querySelectorAll('[data-cell]'));\n  var statusNode=document.getElementById('status');\n\n  function resultFor(state){\n    for(var i=0;i<lines.length;i++){\n      var line=lines[i],a=line[0],b=line[1],c=line[2];\n      if(state[a]&&state[a]===state[b]&&state[a]===state[c])return{winner:state[a],line:line};\n    }\n    return state.every(Boolean)?{winner:'draw',line:[]}:null;\n  }\n  function freeCells(state){\n    var out=[];\n    for(var i=0;i<9;i++)if(!state[i])out.push(i);\n    return out;\n  }\n  function moveCount(){return board.filter(Boolean).length;}\n  function render(){\n    cells.forEach(function(cell,index){\n      var mark=board[index];\n      cell.innerHTML=mark?'<span class=\"mark\">'+mark+'</span>':'';\n      cell.classList.toggle('x',mark==='X');\n      cell.classList.toggle('o',mark==='O');\n      cell.classList.toggle('winner',winningLine.indexOf(index)!==-1);\n      cell.disabled=Boolean(mark)||busy||finished;\n      cell.setAttribute('aria-label','Kotak '+(index+1)+(mark?', berisi '+mark:', kosong'));\n    });\n    document.getElementById('score-you').textContent=String(scores.you);\n    document.getElementById('score-draw').textContent=String(scores.draw);\n    document.getElementById('score-cpu').textContent=String(scores.cpu);\n    document.getElementById('move-count').textContent=moveCount()+' / 9 LANGKAH';\n    document.getElementById('level-description').textContent=descriptions[level];\n    document.querySelectorAll('[data-level]').forEach(function(button){\n      var active=button.getAttribute('data-level')===level;\n      button.classList.toggle('active',active);\n      button.setAttribute('aria-pressed',active?'true':'false');\n    });\n  }\n  function finishRound(){\n    var result=resultFor(board);\n    if(!result)return false;\n    finished=true;busy=false;winningLine=result.line;\n    if(result.winner==='X'){scores.you++;statusNode.textContent='Kamu menang. Permainan yang rapi!';}\n    else if(result.winner==='O'){scores.cpu++;statusNode.textContent='CPU menang. Coba strategi lain.';}\n    else{scores.draw++;statusNode.textContent='Seri. Kalian seimbang.';}\n    render();\n    return true;\n  }\n  function randomMove(state){\n    var choices=freeCells(state);\n    return choices.length?choices[Math.floor(Math.random()*choices.length)]:null;\n  }\n  function immediateMove(state,mark){\n    var choices=freeCells(state);\n    for(var i=0;i<choices.length;i++){\n      var pos=choices[i];state[pos]=mark;\n      var result=resultFor(state);state[pos]='';\n      if(result&&result.winner===mark)return pos;\n    }\n    return null;\n  }\n  function cleverMove(){\n    var win=immediateMove(board,'O');if(win!==null)return win;\n    var block=immediateMove(board,'X');if(block!==null)return block;\n    if(!board[4])return 4;\n    var corners=[0,2,6,8].filter(function(pos){return !board[pos];});\n    if(corners.length)return corners[Math.floor(Math.random()*corners.length)];\n    return randomMove(board);\n  }\n  function minimax(state,isMax,depth){\n    var result=resultFor(state);\n    if(result){\n      if(result.winner==='O')return 10-depth;\n      if(result.winner==='X')return depth-10;\n      return 0;\n    }\n    var choices=freeCells(state),best=isMax?-Infinity:Infinity;\n    for(var i=0;i<choices.length;i++){\n      state[choices[i]]=isMax?'O':'X';\n      var score=minimax(state,!isMax,depth+1);\n      state[choices[i]]='';\n      best=isMax?Math.max(best,score):Math.min(best,score);\n    }\n    return best;\n  }\n  function perfectMove(){\n    var choices=freeCells(board),best=-Infinity,bestMoves=[];\n    for(var i=0;i<choices.length;i++){\n      var pos=choices[i];board[pos]='O';\n      var score=minimax(board,false,1);board[pos]='';\n      if(score>best){best=score;bestMoves=[pos];}\n      else if(score===best)bestMoves.push(pos);\n    }\n    return bestMoves.length?bestMoves[Math.floor(Math.random()*bestMoves.length)]:null;\n  }\n  function chooseCpuMove(){\n    if(level==='easy')return randomMove(board);\n    if(level==='perfect')return perfectMove();\n    return cleverMove();\n  }\n  function playCpu(){\n    cpuTimer=null;\n    if(finished||!busy)return;\n    var pos=chooseCpuMove();\n    if(pos===null||pos===undefined){finishRound();return;}\n    board[pos]='O';\n    if(!finishRound()){\n      busy=false;statusNode.textContent='Giliranmu — pilih satu kotak.';render();\n    }\n  }\n  function playHuman(index){\n    if(busy||finished||board[index])return;\n    board[index]='X';\n    if(finishRound())return;\n    busy=true;statusNode.textContent='CPU sedang berpikir…';render();\n    cpuTimer=window.setTimeout(playCpu,280);\n  }\n  function newRound(){\n    if(cpuTimer!==null){window.clearTimeout(cpuTimer);cpuTimer=null;}\n    board=Array(9).fill('');busy=false;finished=false;winningLine=[];\n    statusNode.textContent='Giliranmu — pilih satu kotak.';\n    render();\n  }\n  cells.forEach(function(cell){\n    cell.addEventListener('click',function(){playHuman(Number(cell.getAttribute('data-cell')));});\n  });\n  document.querySelectorAll('[data-level]').forEach(function(button){\n    button.addEventListener('click',function(){level=button.getAttribute('data-level');render();});\n  });\n  document.getElementById('new-round').addEventListener('click',newRound);\n  document.getElementById('reset-score').addEventListener('click',function(){\n    scores={you:0,draw:0,cpu:0};newRound();\n  });\n  render();\n})();\n</script>\n</body>\n</html>";
}

export async function sendA2UITicTacToe(socket, jid) {
  const htmlPayload = buildTicTacToeHtml();
  const richMessage = createRichMessage({
    htmlPayload,
    text: 'TIC TAC TOE · VS AI\nKamu bermain sebagai X melawan CPU O. Buka kartu untuk mulai bermain.',
  });
  return sendRichMessage(socket, jid, richMessage, {
    title: 'TIC TAC TOE · VS AI',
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
