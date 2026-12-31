import { mediaJobLimiter, MAX_IMAGE_BYTES, validateMedia, imageToJpeg, buildPdf } from '../../services/tools-media.js';

const collections=new Map();
const TTL_MS=5*60*1000;
function clearCollection(key){
 const entry=collections.get(key);
 if(!entry)return false;
 clearTimeout(entry.timer);
 collections.delete(key);
 return true;
}
export function addPdfImage(key,image){
 const current=collections.get(key);
 if(current&&current.images.length>=10)throw new Error('Maksimal 10 gambar per dokumen PDF.');
 if(current)clearTimeout(current.timer);
 const images=current?.images??[];
 images.push(image);
 const timer=setTimeout(()=>collections.delete(key),TTL_MS);
 timer.unref?.();
 collections.set(key,{images,timer});
 return images.length;
}
export function clearPdfCollection(key){return clearCollection(key);}
export function getPdfCollectionCount(key){return collections.get(key)?.images.length??0;}
export function sanitizePdfName(value){
 const base=String(value??'skyverse').replace(/\.pdf$/i,'').replace(/[^a-z0-9_-]/gi,'').slice(0,64)||'skyverse';
 return base+'.pdf';
}
export const command={
 name:'topdf',description:'Mengubah 1–10 gambar menjadi satu dokumen PDF.',category:'tools',
 usage:'topdf add (reply gambar) lalu topdf [nama_file]',examples:['topdf add (reply gambar)','topdf dokumen'],
 permission:'user',minArgs:0,maxArgs:2,cooldown:3000,
 async execute(ctx){
  const key=ctx.senderPhoneJid||ctx.senderJid;
  if(!key)throw new Error('Identitas pengirim tidak tersedia.');
  const args=ctx.parsed.args;
  try{
   if((args[0]??'').toLowerCase()==='add'){
    if(args.length>1)throw new Error('Gunakan .topdf add dengan reply gambar.');
    const image=await mediaJobLimiter.run(async()=>{
     const media=validateMedia(await ctx.media.download(),'image',MAX_IMAGE_BYTES);
     return imageToJpeg(media.buffer);
    });
    const count=addPdfImage(key,image);
    return ctx.reply('Gambar ditambahkan ('+count+'/10). Kirim gambar berikutnya dengan .topdf add, lalu jalankan .topdf [nama_file] untuk membuat PDF. Koleksi berakhir otomatis dalam 5 menit.');
   }
   const filename=sanitizePdfName(args[0]);
   const pdf=await mediaJobLimiter.run(async()=>{
    const collected=collections.get(key)?.images??[];
    let images=[...collected];
    if(images.length===0){
     try{const media=validateMedia(await ctx.media.download(),'image',MAX_IMAGE_BYTES);images.push(await imageToJpeg(media.buffer));}
     catch(error){if(!/Reply atau kirim gambar/.test(error.message))throw error;}
    }
    if(images.length===0)throw new Error('Kirim/reply gambar atau gunakan .topdf add pada setiap gambar terlebih dahulu.');
    if(images.length>10)throw new Error('Maksimal 10 gambar per dokumen PDF.');
    return buildPdf(images);
   });
   clearCollection(key);
   return ctx.socket.sendMessage(ctx.chatId,{document:pdf,mimetype:'application/pdf',fileName:filename},{quoted:ctx.message});
  }catch(error){
   if(error.code==='MEDIA_QUEUE_FULL')return ctx.reply('Antrean media sedang penuh. Coba lagi sebentar.');
   throw error;
  }
 },
};
