import { mediaJobLimiter, MAX_IMAGE_BYTES, validateMedia } from '../../services/tools-media.js';

export async function requestOcrSpace(buffer, language='eng', apiKey=process.env.OCRSPACE_API_KEY) {
  if(!apiKey) return null;
  const form=new FormData();
  form.set('base64Image','data:image/jpeg;base64,'+buffer.toString('base64'));
  form.set('language',language);
  form.set('isOverlayRequired','false');
  const response=await fetch('https://api.ocr.space/parse/image',{method:'POST',headers:{apikey:apiKey,accept:'application/json'},body:form,signal:AbortSignal.timeout(20000)});
  if(!response.ok) throw new Error('OCR.space gagal (HTTP '+response.status+').');
  const payload=await response.json();
  if(payload?.IsErroredOnProcessing===true) throw new Error(String(payload.ErrorMessage?.[0]??'OCR.space gagal memproses gambar.'));
  return payload?.ParsedResults?.map(item=>item?.ParsedText??'').join('\n').trim()||null;
}
async function geminiVision(buffer,mime,config){
  const key=String(config?.geminiApiKey??'').trim();
  if(!key) return null;
  const model=String(config.geminiModel??'gemini-3.5-flash-lite');
  const response=await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':generateContent?key='+encodeURIComponent(key),{
    method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(20000),
    body:JSON.stringify({contents:[{parts:[{text:'Transkripsikan semua teks yang terlihat pada gambar. Pertahankan urutan baris. Jika tidak ada teks, jawab kosong.'},{inline_data:{mime_type:mime,data:buffer.toString('base64')}}]}],generationConfig:{temperature:0,maxOutputTokens:1200}})
  });
  if(!response.ok) throw new Error('Gemini Vision gagal (HTTP '+response.status+').');
  const data=await response.json();
  return data?.candidates?.[0]?.content?.parts?.map(p=>p.text??'').join('\n').trim()||null;
}
export const command={
  name:'ocr',description:'Membaca teks dari gambar.',category:'tools',
  usage:'ocr [ind|eng] (reply/kirim gambar)',examples:['ocr','ocr ind'],
  permission:'user',minArgs:0,maxArgs:1,cooldown:5000,
  async execute(ctx){
    const language=/^(ind|eng)$/i.test(ctx.parsed.args[0]??'')?(ctx.parsed.args[0].toLowerCase()):'eng';
    try{
      const text=await mediaJobLimiter.run(async()=>{
        const media=validateMedia(await ctx.media.download(),'image',MAX_IMAGE_BYTES);
        try{return await requestOcrSpace(media.buffer,language);}
        catch(error){const fallback=await geminiVision(media.buffer,media.mimetype,ctx.config);if(fallback)return fallback;throw error;}
      });
      return ctx.reply(text?('*Hasil OCR*\n'+text.slice(0,3500)):'Tidak ada teks yang terdeteksi pada gambar.');
    }catch(error){
      if(error.code==='MEDIA_QUEUE_FULL') return ctx.reply('Antrean media sedang penuh. Coba lagi sebentar.');
      if(!process.env.OCRSPACE_API_KEY&&!ctx.config?.geminiApiKey) return ctx.reply('OCR belum dikonfigurasi. Isi OCRSPACE_API_KEY atau GEMINI_API_KEY di environment bot.');
      throw error;
    }
  },
};
