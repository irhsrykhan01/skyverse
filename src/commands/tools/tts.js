import { mediaJobLimiter, splitSpeechText, convertToOpus } from '../../services/tools-media.js';

const LANGUAGES = new Set(['id','en','ja','ko','ar','jv','su','zh','es','fr','de','it','pt','ru','th','vi','hi','ms','tr']);
export function parseTtsArgs(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('Masukkan teks yang ingin diucapkan.');
  const first = text.split(/\s+/u)[0].toLowerCase();
  if (LANGUAGES.has(first)) return { language:first, text:text.slice(first.length).trim() };
  return { language:'id', text };
}
export const command = {
  name:'tts', description:'Mengubah teks menjadi voice note WhatsApp.', category:'tools',
  usage:'tts [kode_bahasa] <teks>', examples:['tts Halo semuanya','tts en Hello everyone'],
  permission:'user', minArgs:1, maxArgs:null, cooldown:5000,
  async execute(ctx) {
    const parsed=parseTtsArgs(ctx.parsed.rawArgs);
    if (!parsed.text || parsed.text.length>400) throw new Error('Teks TTS wajib diisi dan maksimal 400 karakter.');
    try {
      const audio=await mediaJobLimiter.run(async()=>{
        const chunks=splitSpeechText(parsed.text,190);
        const pieces=[];
        for(const chunk of chunks){
          const url=new URL('https://translate.google.com/translate_tts');
          url.search=new URLSearchParams({ie:'UTF-8',client:'tw-ob',tl:parsed.language,q:chunk}).toString();
          const response=await fetch(url,{headers:{accept:'audio/mpeg','user-agent':'Mozilla/5.0 SkyVerse/1.0'},signal:AbortSignal.timeout(12000)});
          if(!response.ok) throw new Error('Layanan TTS gagal (HTTP '+response.status+').');
          pieces.push(Buffer.from(await response.arrayBuffer()));
        }
        return convertToOpus(Buffer.concat(pieces),'mp3');
      });
      return ctx.socket.sendMessage(ctx.chatId,{audio,mimetype:'audio/ogg; codecs=opus',ptt:true},{quoted:ctx.message});
    }catch(error){
      if(error.code==='MEDIA_QUEUE_FULL') return ctx.reply('Antrean media sedang penuh. Coba lagi sebentar.');
      throw error;
    }
  },
};
