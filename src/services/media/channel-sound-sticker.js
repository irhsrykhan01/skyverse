import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_STICKER_BYTES = 500 * 1024;
const MAX_AUDIO_BYTES = 950 * 1024;

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', (error) => reject(new Error(`${command} tidak tersedia: ${error.message}`)));
    child.once('close', (code) => {
      const out = Buffer.concat(stdout).toString();
      const err = Buffer.concat(stderr).toString().trim();
      if (code === 0) return resolve(out);
      reject(new Error(`${command} gagal (${code}): ${err || out || 'unknown error'}`));
    });
  });
}

function isWebp(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 20
    && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    && buffer.readUInt32LE(4) + 8 === buffer.length;
}

function isAnimatedWebp(buffer) {
  if (!isWebp(buffer)) return false;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    if (end > buffer.length) return false;
    if (type === 'ANIM' || type === 'ANMF') return true;
    if (type === 'VP8X' && size > 0 && (buffer[offset + 8] & 0x02)) return true;
    offset = end + (size & 1);
  }
  return false;
}

export async function toChannelSoundSticker(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) {
    throw new Error('Media kosong atau tidak valid.');
  }

  const dir = await mkdtemp(join(tmpdir(), 'skyverse-sendstc-'));
  const inputPath = join(dir, 'input.bin');
  const stickerPath = join(dir, 'sticker.webp');
  const audioPath = join(dir, 'audio.ogg');

  try {
    await writeFile(inputPath, buffer);
    const probeText = await run('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration:stream=codec_type',
      '-of', 'json',
      inputPath,
    ]);
    const probe = JSON.parse(probeText);
    const sourceDuration = Number(probe.format?.duration);
    if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) {
      throw new Error('Durasi media tidak dapat dibaca.');
    }

    const streams = Array.isArray(probe.streams) ? probe.streams : [];
    const hasVideo = streams.some((stream) => stream.codec_type === 'video');
    const hasAudio = streams.some((stream) => stream.codec_type === 'audio');
    if (!hasAudio) throw new Error('Media tidak memiliki audio.');
    if (!hasVideo && !hasAudio) throw new Error('Media tidak memiliki video atau audio.');

    const seconds = Math.min(sourceDuration, 30);
    const initialFps = seconds > 15 ? 8 : seconds > 8 ? 12 : 15;
    const initialQuality = seconds > 15 ? 45 : 65;

    async function encodeSticker(fps, quality) {
      const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
      if (hasVideo) {
        args.push('-i', inputPath);
      } else {
        args.push(
          '-f', 'lavfi',
          '-i', `color=c=#121212:s=512x512:r=${fps}`,
          '-i', inputPath,
        );
      }
      args.push(
        '-t', String(seconds),
        '-map', hasVideo ? '0:v:0' : '0:v:0',
        '-vf', `scale=512:512:force_original_aspect_ratio=increase:flags=lanczos,crop=512:512,fps=${fps},setsar=1,format=yuva420p`,
        '-c:v', 'libwebp',
        '-lossless', '0',
        '-compression_level', '6',
        '-q:v', String(quality),
        '-loop', '0',
        '-preset', 'default',
        '-an',
        '-vsync', '0',
        '-f', 'webp',
        stickerPath,
      );
      await run('ffmpeg', args);
      const output = await readFile(stickerPath);
      if (!isAnimatedWebp(output)) throw new Error('FFmpeg tidak menghasilkan animasi WebP yang valid.');
      return output;
    }

    let sticker = await encodeSticker(initialFps, initialQuality);
    let selected = { fps: initialFps, quality: initialQuality };

    // Exactly one fallback encode: no multi-profile retry loop.
    if (sticker.length > MAX_STICKER_BYTES) {
      sticker = await encodeSticker(6, 30);
      selected = { fps: 6, quality: 30 };
    }
    if (sticker.length > MAX_STICKER_BYTES) {
      throw new Error('Video masih melebihi batas 500 KB setelah satu kali kompresi tambahan. Coba video yang lebih singkat atau gerakannya lebih sederhana.');
    }

    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', inputPath,
      '-map', '0:a:0',
      '-vn',
      '-t', String(seconds),
      '-map_metadata', '-1',
      '-map_chapters', '-1',
      '-c:a', 'libopus',
      '-b:a', '64k',
      '-ar', '48000',
      '-ac', '1',
      '-application', 'audio',
      '-frame_duration', '20',
      '-f', 'ogg',
      audioPath,
    ]);
    const audio = await readFile(audioPath);
    if (audio.length < 100 || audio.subarray(0, 4).toString('ascii') !== 'OggS') {
      throw new Error('Audio Opus hasil konversi tidak valid.');
    }
    if (audio.length > MAX_AUDIO_BYTES) {
      throw new Error('Audio hasil kompresi melewati batas 950 KB.');
    }

    return {
      sticker,
      audio,
      seconds,
      trimmed: sourceDuration > seconds + 0.25,
      fps: selected.fps,
      quality: selected.quality,
      stickerBytes: sticker.length,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
