import WebP from 'node-webpmux';

const DEFAULT_METADATA = Object.freeze({
  'sticker-pack-id': 'com.skyverse.sticker',
  'sticker-pack-name': 'SkyVerse',
  'sticker-pack-publisher': 'SkyVerse Bot',
  emojis: [],
  'android-app-store-link': '',
  'ios-app-store-link': '',
  website: '',
});

function readUInt16(buffer, offset, littleEndian) {
  return littleEndian ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset);
}

function readUInt32(buffer, offset, littleEndian) {
  return littleEndian ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset);
}

/**
 * Read the WhatsApp sticker metadata stored in TIFF/EXIF tag 0x5741.
 * Supports both little-endian (II) and big-endian (MM) TIFF headers.
 */
export function parseStickerExif(exifBuffer) {
  if (!Buffer.isBuffer(exifBuffer) || exifBuffer.length < 14) {
    throw new Error('EXIF sticker terlalu pendek atau tidak valid.');
  }

  const byteOrder = exifBuffer.subarray(0, 2).toString('ascii');
  if (byteOrder !== 'II' && byteOrder !== 'MM') {
    throw new Error('Byte order TIFF EXIF sticker tidak dikenali.');
  }
  const littleEndian = byteOrder === 'II';
  if (readUInt16(exifBuffer, 2, littleEndian) !== 42) {
    throw new Error('Magic number TIFF EXIF sticker tidak valid.');
  }

  const ifdOffset = readUInt32(exifBuffer, 4, littleEndian);
  if (ifdOffset + 2 > exifBuffer.length) {
    throw new Error('Offset IFD EXIF sticker berada di luar buffer.');
  }
  const entryCount = readUInt16(exifBuffer, ifdOffset, littleEndian);
  const entriesStart = ifdOffset + 2;
  if (entriesStart + entryCount * 12 + 4 > exifBuffer.length) {
    throw new Error('Directory IFD EXIF sticker terpotong.');
  }

  for (let index = 0; index < entryCount; index += 1) {
    const entryOffset = entriesStart + index * 12;
    const tag = readUInt16(exifBuffer, entryOffset, littleEndian);
    if (tag !== 0x5741) continue;

    const type = readUInt16(exifBuffer, entryOffset + 2, littleEndian);
    const byteLength = readUInt32(exifBuffer, entryOffset + 4, littleEndian);
    if (type !== 7 || byteLength === 0 || byteLength > 1024 * 1024) {
      throw new Error('Field metadata WhatsApp EXIF memiliki tipe atau ukuran tidak valid.');
    }

    const valueOffset = byteLength <= 4
      ? entryOffset + 8
      : readUInt32(exifBuffer, entryOffset + 8, littleEndian);
    if (valueOffset < 0 || valueOffset + byteLength > exifBuffer.length) {
      throw new Error('Data JSON metadata WhatsApp EXIF berada di luar buffer.');
    }

    const jsonText = exifBuffer.subarray(valueOffset, valueOffset + byteLength)
      .toString('utf8');
    let metadata;
    try {
      metadata = JSON.parse(jsonText);
    } catch {
      throw new Error('JSON metadata WhatsApp EXIF tidak valid.');
    }
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw new Error('Metadata WhatsApp EXIF harus berupa object JSON.');
    }
    return metadata;
  }

  return null;
}

export function buildStickerExif(metadata) {
  const json = Buffer.from(JSON.stringify(metadata), 'utf8');
  const header = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  header.writeUInt32LE(json.length, 14);
  return Buffer.concat([header, json]);
}

export async function readStickerMetadata(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    throw new Error('Data sticker kosong atau tidak valid.');
  }
  const image = new WebP.Image();
  await image.load(buffer);
  if (!image.exif || image.exif.length === 0) return null;
  return parseStickerExif(Buffer.from(image.exif));
}

export async function addExif(buffer, {
  packname,
  author,
  metadata: metadataOverride,
  soundSha256,
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    throw new Error('Data sticker kosong atau tidak valid.');
  }
  const pack = String(packname ?? '').trim().slice(0, 100);
  const publisher = String(author ?? '').trim().slice(0, 100);
  if (!pack) throw new Error('Nama pack wajib diisi.');
  if (!publisher) throw new Error('Author wajib diisi.');

  try {
    const image = new WebP.Image();
    await image.load(buffer);

    const existing = metadataOverride !== undefined
      ? metadataOverride
      : await readStickerMetadata(buffer);
    const metadata = {
      ...DEFAULT_METADATA,
      ...(existing && typeof existing === 'object' ? existing : {}),
      'sticker-pack-name': pack,
      'sticker-pack-publisher': publisher,
    };

    // A sound hash is valid only for the exact final OGG/Opus attachment.
    // Never carry a stale source hash through a metadata rewrite; callers that
    // have the matching final audio must explicitly provide its new hash.
    if (typeof soundSha256 === 'string' && soundSha256) {
      metadata['sound-sha256'] = soundSha256;
    } else {
      delete metadata['sound-sha256'];
    }

    image.exif = buildStickerExif(metadata);
    const output = await image.save(null);
    if (!Buffer.isBuffer(output) || output.length < 16) {
      throw new Error('Metadata sticker gagal dibuat.');
    }

    const verified = await readStickerMetadata(output);
    if (verified?.['sticker-pack-name'] !== pack
      || verified?.['sticker-pack-publisher'] !== publisher) {
      throw new Error('Verifikasi metadata sticker setelah penulisan gagal.');
    }
    return output;
  } catch (error) {
    throw new Error(`Gagal mengubah metadata sticker: ${error.message}`);
  }
}
