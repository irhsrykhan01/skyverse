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


function makeWebpChunk(type, payload) {
  const header = Buffer.alloc(8);
  header.write(type, 0, 4, 'ascii');
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload, payload.length & 1 ? Buffer.from([0]) : Buffer.alloc(0)]);
}

function writeUInt24LE(buffer, value, offset) {
  buffer[offset] = value & 0xff;
  buffer[offset + 1] = (value >>> 8) & 0xff;
  buffer[offset + 2] = (value >>> 16) & 0xff;
}

function getWebpCanvasDimensions(chunks) {
  const vp8l = chunks.find((chunk) => chunk.type === 'VP8L');
  if (vp8l && vp8l.payload.length >= 5 && vp8l.payload[0] === 0x2f) {
    const data = vp8l.payload;
    return {
      width: 1 + (((data[2] & 0x3f) << 8) | data[1]),
      height: 1 + (((data[4] & 0x0f) << 10) | (data[3] << 2) | ((data[2] & 0xc0) >>> 6)),
    };
  }
  const vp8 = chunks.find((chunk) => chunk.type === 'VP8 ');
  if (vp8 && vp8.payload.length >= 10
    && vp8.payload[3] === 0x9d && vp8.payload[4] === 0x01 && vp8.payload[5] === 0x2a) {
    return {
      width: vp8.payload.readUInt16LE(6) & 0x3fff,
      height: vp8.payload.readUInt16LE(8) & 0x3fff,
    };
  }
  throw new Error('Dimensi WebP tidak dapat dibaca untuk menambahkan header VP8X.');
}

/**
 * Replace WhatsApp EXIF metadata at RIFF chunk level. Image and animation
 * payloads are copied byte-for-byte; no decode or re-encode is performed.
 */
export function replaceStickerExifChunk(buffer, metadata) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20
    || buffer.subarray(0, 4).toString('ascii') !== 'RIFF'
    || buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
    || buffer.readUInt32LE(4) + 8 !== buffer.length) {
    throw new Error('Data WebP untuk metadata sticker tidak valid.');
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new Error('Metadata sticker harus berupa object JSON.');
  }

  const chunks = [];
  let offset = 12;
  while (offset < buffer.length) {
    if (offset + 8 > buffer.length) throw new Error('Header chunk WebP terpotong.');
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    const chunkEnd = payloadEnd + (size & 1);
    if (payloadEnd > buffer.length || chunkEnd > buffer.length) {
      throw new Error('Payload chunk WebP berada di luar RIFF.');
    }
    chunks.push({
      type,
      payload: buffer.subarray(payloadStart, payloadEnd),
      raw: buffer.subarray(offset, chunkEnd),
    });
    offset = chunkEnd;
  }

  const vp8xIndex = chunks.findIndex((chunk) => chunk.type === 'VP8X');
  if (vp8xIndex >= 0) {
    const vp8x = chunks[vp8xIndex];
    if (vp8x.payload.length !== 10) throw new Error('Chunk VP8X harus memiliki payload 10 byte.');
    const payload = Buffer.from(vp8x.payload);
    payload[0] |= 0x08;
    chunks[vp8xIndex] = { type: 'VP8X', payload, raw: makeWebpChunk('VP8X', payload) };
  } else {
    const { width, height } = getWebpCanvasDimensions(chunks);
    if (!Number.isInteger(width) || !Number.isInteger(height)
      || width < 1 || height < 1 || width > 0x1000000 || height > 0x1000000) {
      throw new Error('Dimensi WebP tidak valid untuk header VP8X.');
    }
    let flags = 0x08;
    if (chunks.some((chunk) => chunk.type === 'ANIM' || chunk.type === 'ANMF')) flags |= 0x02;
    if (chunks.some((chunk) => chunk.type === 'ICCP')) flags |= 0x20;
    if (chunks.some((chunk) => chunk.type === 'XMP ')) flags |= 0x04;
    const vp8l = chunks.find((chunk) => chunk.type === 'VP8L');
    if (chunks.some((chunk) => chunk.type === 'ALPH')
      || (vp8l && vp8l.payload.length >= 5 && (vp8l.payload[4] & 0x10))) flags |= 0x10;
    const payload = Buffer.alloc(10);
    payload[0] = flags;
    writeUInt24LE(payload, width - 1, 4);
    writeUInt24LE(payload, height - 1, 7);
    chunks.unshift({ type: 'VP8X', payload, raw: makeWebpChunk('VP8X', payload) });
  }

  const outputChunks = chunks
    .filter((chunk) => chunk.type !== 'EXIF')
    .map((chunk) => chunk.raw);
  outputChunks.push(makeWebpChunk('EXIF', buildStickerExif(metadata)));
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...outputChunks]);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

export async function rewriteStickerExif(buffer, {
  packname,
  author,
  metadata: metadataOverride,
  soundSha256,
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) {
    throw new Error('Data sticker kosong atau tidak valid.');
  }
  const pack = String(packname ?? '').trim().slice(0, 100);
  const publisher = String(author ?? '').trim().slice(0, 100);
  if (!pack) throw new Error('Nama pack wajib diisi.');
  if (!publisher) throw new Error('Author wajib diisi.');

  try {
    const existing = metadataOverride !== undefined
      ? metadataOverride
      : await readStickerMetadata(buffer);
    const metadata = {
      ...DEFAULT_METADATA,
      ...(existing && typeof existing === 'object' ? existing : {}),
      'sticker-pack-name': pack,
      'sticker-pack-publisher': publisher,
    };
    if (typeof soundSha256 === 'string' && soundSha256) {
      metadata['sound-sha256'] = soundSha256;
    } else {
      delete metadata['sound-sha256'];
    }
    const output = replaceStickerExifChunk(buffer, metadata);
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
