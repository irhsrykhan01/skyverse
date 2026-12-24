import { randomBytes } from 'node:crypto';
import WebP from 'node-webpmux';

function isValidWebp(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 20
    && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    && buffer.readUInt32LE(4) + 8 === buffer.length;
}

export const DEFAULT_STICKER_PACK_NAME = 'SkyVerse';
export const DEFAULT_STICKER_PACK_AUTHOR = 'SkyVerse Bot\nhttps://whatsapp.com/channel/0029VbDvKHfKGGGO3vvGMg0w';

export async function injectStickerExif(webpBuffer, packname = DEFAULT_STICKER_PACK_NAME, author = DEFAULT_STICKER_PACK_AUTHOR, { soundSticker = false } = {}) {
  if (!isValidWebp(webpBuffer)) throw new Error('Data WebP untuk metadata sticker tidak valid.');
  const image = new WebP.Image();
  await image.load(webpBuffer);
  const metadata = {
    'sticker-pack-id': randomBytes(16).toString('hex'),
    'sticker-pack-name': String(packname).slice(0, 128),
    'sticker-pack-publisher': String(author).slice(0, 128),
    emojis: ['🔊'],
    ...(soundSticker ? { 'skyverse-sound-sticker': true } : {}),
  };
  const json = Buffer.from(JSON.stringify(metadata), 'utf8');
  const exifHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  exifHeader.writeUInt32LE(json.length, 14);
  image.exif = Buffer.concat([exifHeader, json]);
  const output = await image.save(null);
  const result = Buffer.isBuffer(output) ? output : Buffer.from(output);
  if (!isValidWebp(result)) throw new Error('Metadata EXIF menghasilkan WebP yang tidak valid.');
  return result;
}
