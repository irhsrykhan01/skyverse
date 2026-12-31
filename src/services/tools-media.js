import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from 'canvas';
import { runProcess } from './media/ffmpeg.js';
import { mediaJobLimiter } from './media-job-limiter.js';
export { mediaJobLimiter };
export const MAX_IMAGE_BYTES=5*1024*1024;
export const MAX_AUDIO_BYTES=10*1024*1024;
export function validateMedia(media,type,maxBytes){
 if(!media||media.type!==type||!Buffer.isBuffer(media.buffer))throw new Error('Reply atau kirim '+(type==='image'?'gambar':'audio')+' terlebih dahulu.');
 if(!media.buffer.length||media.buffer.length>maxBytes)throw new Error('Ukuran media tidak valid atau melebihi batas '+Math.round(maxBytes/1024/1024)+' MB.');
 return media;
}
export async function withTempDir(task){
 const dir=await mkdtemp(join(tmpdir(),'skyverse-tools-'));
 try{return await task(dir);}finally{await rm(dir,{recursive:true,force:true});}
}
export function splitSpeechText(text,max=190){
 const chunks=[];let rest=String(text).trim();
 while(rest.length>max){let cut=rest.lastIndexOf(' ',max);if(cut<Math.floor(max*.55))cut=max;chunks.push(rest.slice(0,cut).trim());rest=rest.slice(cut).trim();}
 if(rest)chunks.push(rest);return chunks;
}
export async function imageToJpeg(buffer,maxSide=1600){
 const image=await loadImage(buffer);const scale=Math.min(1,maxSide/Math.max(image.width,image.height));
 const width=Math.max(1,Math.round(image.width*scale)),height=Math.max(1,Math.round(image.height*scale));
 const canvas=createCanvas(width,height),context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,width,height);context.drawImage(image,0,0,width,height);
 return {buffer:canvas.toBuffer('image/jpeg',{quality:.86,progressive:false}),width,height};
}
export function buildPdf(images){
 if(!Array.isArray(images)||images.length<1||images.length>10)throw new Error('PDF membutuhkan 1–10 gambar.');
 const objects=[];const add=v=>{objects.push(Buffer.isBuffer(v)?v:Buffer.from(v,'binary'));return objects.length;};
 const pagesId=add('');const pageIds=[];
 for(const entry of images){
  const jpeg=Buffer.isBuffer(entry)?entry:entry.buffer,width=Number(entry.width??1600),height=Number(entry.height??1600);
  if(!Buffer.isBuffer(jpeg)||jpeg[0]!==255||jpeg[1]!==216||!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1)throw new Error('JPEG hasil konversi tidak valid.');
  const imageId=add(Buffer.concat([Buffer.from('<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+jpeg.length+' >>\nstream\n'),jpeg,Buffer.from('\nendstream')]));
  const scale=Math.min(595/width,842/height),w=Math.round(width*scale),h=Math.round(height*scale);
  const content=Buffer.from('q '+w+' 0 0 '+h+' '+Math.round((595-w)/2)+' '+Math.round((842-h)/2)+' cm /Im0 Do Q');
  const contentId=add(Buffer.concat([Buffer.from('<< /Length '+content.length+' >>\nstream\n'),content,Buffer.from('\nendstream')]));
  pageIds.push(add('<< /Type /Page /Parent '+pagesId+' 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 '+imageId+' 0 R >> >> /Contents '+contentId+' 0 R >>'));
 }
 objects[pagesId-1]=Buffer.from('<< /Type /Pages /Kids ['+pageIds.map(x=>x+' 0 R').join(' ')+'] /Count '+pageIds.length+' >>');
 const catalogId=add('<< /Type /Catalog /Pages '+pagesId+' 0 R >>');
 const chunks=[Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n','binary')],offsets=[0];let offset=chunks[0].length;
 objects.forEach((body,i)=>{offsets.push(offset);const h=Buffer.from((i+1)+' 0 obj\n'),t=Buffer.from('\nendobj\n');chunks.push(h,body,t);offset+=h.length+body.length+t.length;});
 const xrefOffset=offset;const xref='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');
 chunks.push(Buffer.from(xref+'trailer\n<< /Size '+(objects.length+1)+' /Root '+catalogId+' 0 R >>\nstartxref\n'+xrefOffset+'\n%%EOF\n'));
 return Buffer.concat(chunks);
}
export async function convertToOpus(input,extension='mp3'){
 return withTempDir(async dir=>{const source=join(dir,'input.'+extension),output=join(dir,'output.ogg');await writeFile(source,input);
 await runProcess('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y','-i',source,'-vn','-ac','1','-ar','48000','-c:a','libopus','-b:a','48k','-f','ogg',output],{timeoutMs:30000});
 return readFile(output);});
}
