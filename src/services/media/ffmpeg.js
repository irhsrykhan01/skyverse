import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_STATIC_STICKER_BYTES = 100 * 1024;
const MAX_ANIMATED_STICKER_BYTES = 500 * 1024;
const MAX_ANIMATED_FRAMES = 180;

function runProcess(command, args) {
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
      if (code === 0) return resolve({ stdout: out, stderr: err });
      reject(new Error(`${command} gagal (${code}): ${err || out || 'unknown error'}`));
    });
  });
}

function isWebp(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 20 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP' && buffer.readUInt32LE(4) + 8 === buffer.length;
}

function isAnimatedWebp(buffer) {
  if (!isWebp(buffer)) return false;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > buffer.length) return false;
    if (type === 'ANIM' || type === 'ANMF') return true;
    if (type === 'VP8X' && size >= 1 && (buffer[dataStart] & 0x02)) return true;
    offset = dataEnd + (size & 1);
  }
  return false;
}

function countAnimatedFrames(buffer) {
  if (!isAnimatedWebp(buffer)) return 1;
  let offset = 12;
  let frames = 0;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const dataEnd = offset + 8 + size;
    if (dataEnd > buffer.length) break;
    if (type === 'ANMF') frames += 1;
    offset = dataEnd + (size & 1);
  }
  return Math.max(1, Math.min(frames, MAX_ANIMATED_FRAMES));
}

async function withTempMedia(input, outputExtension, buildArgs) {
  const dir = await mkdtemp(join(tmpdir(), 'skyverse-media-'));
  const inputPath = join(dir, 'input.bin');
  const outputPath = join(dir, `output${outputExtension}`);
  try {
    if (!Buffer.isBuffer(input) || input.length < 16) throw new Error('Input media kosong atau tidak valid.');
    await writeFile(inputPath, input);
    await runProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...buildArgs(inputPath, outputPath)]);
    const output = await readFile(outputPath);
    if (output.length < 16) throw new Error('FFmpeg tidak menghasilkan output yang valid.');
    await runProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', outputPath, '-f', 'null', '-']);
    return output;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function extractAnimatedFrames(buffer, dir) {
  if (!isAnimatedWebp(buffer)) throw new Error('Input bukan sticker WebP bergerak yang valid.');
  const inputPath = join(dir, 'animated.webp');
  await writeFile(inputPath, buffer);
  const frameCount = countAnimatedFrames(buffer);
  if (frameCount < 2) throw new Error('Sticker tidak memiliki frame animasi yang cukup untuk dijadikan video.');
  const frames = [];
  for (let index = 1; index <= frameCount; index += 1) {
    const framePath = join(dir, `frame-${String(index).padStart(4, '0')}.webp`);
    await runProcess('webpmux', ['-get', 'frame', String(index), inputPath, '-o', framePath]);
    const frame = await readFile(framePath);
    if (!isWebp(frame)) throw new Error(`Frame WebP ${index} hasil ekstraksi tidak valid.`);
    frames.push(framePath);
  }
  return frames;
}

async function animatedWebpToVideo(buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'skyverse-animated-webp-'));
  try {
    const frames = await extractAnimatedFrames(buffer, dir);
    const outputPath = join(dir, 'output.mp4');
    await runProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-framerate', '30', '-i', join(dir, 'frame-%04d.webp'), '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-movflags', '+faststart', '-frames:v', String(frames.length), outputPath]);
    const output = await readFile(outputPath);
    if (output.length < 1024) throw new Error('Video hasil ekstraksi WebP kosong atau terlalu kecil.');
    await runProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', outputPath, '-f', 'null', '-']);
    return output;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function animatedWebpToFirstFrame(buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'skyverse-webp-frame-'));
  try {
    const inputPath = join(dir, 'animated.webp');
    const framePath = join(dir, 'frame.webp');
    await writeFile(inputPath, buffer);
    await runProcess('webpmux', ['-get', 'frame', '1', inputPath, '-o', framePath]);
    const frame = await readFile(framePath);
    if (!isWebp(frame)) throw new Error('Frame pertama WebP tidak valid.');
    return frame;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function framesToAnimatedWebp(frames) {
  if (!Array.isArray(frames) || frames.length < 2) throw new Error('Minimal 2 frame diperlukan untuk BratVid.');
  if (frames.length > MAX_ANIMATED_FRAMES) throw new Error(`Frame animasi terlalu banyak (maksimal ${MAX_ANIMATED_FRAMES}).`);

  const dir = await mkdtemp(join(tmpdir(), 'skyverse-bratvid-'));
  try {
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index];
      if (!Buffer.isBuffer(frame) || frame.length < 16) throw new Error(`Frame ${index + 1} tidak valid.`);
      await writeFile(join(dir, `frame-${String(index + 1).padStart(4, '0')}.webp`), frame);
    }

    const outputPath = join(dir, 'bratvid.webp');
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-framerate', '3',
      '-i', join(dir, 'frame-%04d.webp'),
      '-vf', `${scaleFilter()},format=rgba`,
      '-c:v', 'libwebp', '-lossless', '0', '-q:v', '55',
      '-compression_level', '6', '-loop', '0', '-an', '-f', 'webp', outputPath,
    ]);

    const output = await readFile(outputPath);
    if (output.length < 16) throw new Error('FFmpeg tidak menghasilkan BratVid yang valid.');
    await runProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', outputPath, '-f', 'null', '-']);
    return throwOversize(output, MAX_ANIMATED_STICKER_BYTES, 'Sticker animasi');
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function videoToVideoNote(buffer, { maxDuration = 60 } = {}) {
  const duration = Math.max(1, Math.min(60, Number(maxDuration) || 60));
  return withTempMedia(buffer, '.mp4', (input, output) => [
    '-i', input,
    '-t', String(duration),
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', 'scale=512:512:force_original_aspect_ratio=increase:flags=lanczos,crop=512:512,setsar=1,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-r', '30',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', '-pix_fmt', 'yuv420p', '-f', 'mp4', output,
  ]);
}

function scaleFilter() { return 'scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=512:512:-1:-1:color=black@0'; }
function throwOversize(buffer, limit, kind) { if (buffer.length > limit) throw new Error(`${kind} terlalu besar (${Math.ceil(buffer.length / 1024)} KB).`); return buffer; }
function escapeDrawtext(text) { return String(text).replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%'); }

function videoToMp4(buffer, { maxDuration = 60 } = {}) {
  const duration = Math.max(1, Math.min(60, Number(maxDuration) || 60));
  return withTempMedia(buffer, '.mp4', (input, output) => [
    '-i', input,
    '-t', String(duration),
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,setsar=1,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-r', '30',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', '-pix_fmt', 'yuv420p', '-f', 'mp4', output,
  ]);
}

function imageToMp4(buffer, { duration = 3 } = {}) {
  const seconds = Math.max(1, Math.min(15, Number(duration) || 3));
  return withTempMedia(buffer, '.mp4', (input, output) => [
    '-loop', '1',
    '-i', input,
    '-t', String(seconds),
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-crf', '23',
    '-r', '30', '-an', '-movflags', '+faststart', '-pix_fmt', 'yuv420p', '-f', 'mp4', output,
  ]);
}

export function toMp4(buffer, { sourceType = 'video', maxDuration = 60, imageDuration = 3 } = {}) {
  if (sourceType === 'image') return imageToMp4(buffer, { duration: imageDuration });
  if (sourceType === 'video') return videoToMp4(buffer, { maxDuration });
  throw new Error('toMp4 hanya mendukung input gambar atau video.');
}
export function toMp3(buffer) { return withTempMedia(buffer, '.mp3', (input, output) => ['-i', input, '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-ar', '44100', '-ac', '2', '-b:a', '192k', '-id3v2_version', '3', '-write_xing', '0', '-f', 'mp3', output]); }
export async function toImage(buffer) { const source = isAnimatedWebp(buffer) ? await animatedWebpToFirstFrame(buffer) : buffer; return withTempMedia(source, '.jpg', (input, output) => ['-i', input, '-frames:v', '1', '-map_metadata', '-1', '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2', output]); }
export async function toVideo(buffer, { sourceType = 'sticker', animated = false, videoNote = false, maxDuration = 60 } = {}) { if (videoNote) return videoToVideoNote(buffer, { maxDuration }); if (sourceType !== 'sticker') throw new Error('tovideo hanya mendukung sticker bergerak.'); if (!isAnimatedWebp(buffer)) { if (!animated) throw new Error('tovideo hanya menerima sticker bergerak.'); throw new Error('Sticker ditandai bergerak tetapi WebP tidak berisi frame animasi yang valid.'); } return animatedWebpToVideo(buffer); }
export function toVoiceNote(buffer) { return withTempMedia(buffer, '.ogg', (input, output) => ['-i', input, '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-vbr', 'on', '-application', 'voip', '-frame_duration', '20', '-avoid_negative_ts', 'make_zero', '-f', 'ogg', output]); }
export function toHd(buffer, { scale = 2 } = {}) { const multiplier = Number(scale); if (![2, 4].includes(multiplier)) throw new Error('HD hanya mendukung scale 2x atau 4x.'); return withTempMedia(buffer, '.jpg', (input, output) => ['-i', input, '-vf', `scale=iw*${multiplier}:ih*${multiplier}:flags=lanczos,format=yuv420p`, '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '2', '-f', 'image2', output]); }
function wrapMemeText(value, maxChars = 20) { const words = String(value).trim().toUpperCase().split(/\s+/).filter(Boolean); const lines = []; let line = ''; for (const word of words) { const next = line ? `${line} ${word}` : word; if (line && next.length > maxChars) { lines.push(line); line = word; } else line = next; } if (line) lines.push(line); return lines.join('\\n'); }
function memeTextFilter(text, position) { const wrapped = escapeDrawtext(wrapMemeText(text)); const y = position === 'top' ? '24' : 'h-text_h-24'; return `drawtext=font='DejaVu Sans:style=Bold':text='${wrapped}':fontcolor=white:fontsize=56:borderw=7:bordercolor=black:x=(w-text_w)/2:y=${y}:line_spacing=4`; }
export function toSmeme(buffer, { top = '', bottom = '' } = {}) { const filters = []; if (top) filters.push(memeTextFilter(top, 'top')); if (bottom) filters.push(memeTextFilter(bottom, 'bottom')); if (!filters.length) throw new Error('Teks meme tidak boleh kosong.'); return withTempMedia(buffer, '.jpg', (input, output) => ['-i', input, '-vf', `${scaleFilter()},${filters.join(',')}`, '-frames:v', '1', '-map_metadata', '-1', '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2', output]); }
export async function toStickerWatermark(buffer, { pack = 'SkyVerse', author = 'SkyVerse Bot' } = {}) { return withTempMedia(buffer, '.webp', (input, output) => ['-i', input, '-vf', `${scaleFilter()},format=rgba`, '-frames:v', '1', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '75', '-preset', 'picture', '-metadata', `comment=${pack} | ${author}`, '-f', 'webp', output]); }
export function toSticker(buffer) { return withTempMedia(buffer, '.webp', (input, output) => ['-i', input, '-frames:v', '1', '-vf', scaleFilter(), '-c:v', 'libwebp', '-lossless', '0', '-q:v', '55', '-compression_level', '6', '-preset', 'picture', '-an', '-f', 'webp', output]).then((output) => throwOversize(output, MAX_STATIC_STICKER_BYTES, 'Sticker')); }
export function toAnimatedSticker(buffer) { return withTempMedia(buffer, '.webp', (input, output) => ['-t', '6', '-i', input, '-vf', `fps=8,${scaleFilter()}`, '-c:v', 'libwebp', '-lossless', '0', '-q:v', '55', '-compression_level', '6', '-loop', '0', '-an', '-f', 'webp', output]).then((output) => throwOversize(output, MAX_ANIMATED_STICKER_BYTES, 'Sticker animasi')); }
const SOUND_STICKER_SAMPLE_FPS = 10;
const SOUND_STICKER_SAMPLE_QUALITY = [75, 60, 45, 30, 20, 12, 6];
const SOUND_STICKER_FPS = [21, 18, 15, 12, 10, 8, 6, 5];
const SOUND_STICKER_MAX_FRAMES = 360;
const SOUND_STICKER_BUDGET_RATIO = 0.93;
const SOUND_STICKER_MAX_FULL_ENCODES = 5;

function soundStickerSampleWindows(duration) {
  const windowSeconds = Math.min(1, duration);
  if (duration <= 3) return [{ start: 0, end: duration }];
  return Array.from({ length: 3 }, (_, index) => {
    const start = ((duration - windowSeconds) * (index + 0.5)) / 3;
    return { start, end: start + windowSeconds };
  });
}

function soundStickerFilter(fps) {
  return "scale=512:512:force_original_aspect_ratio=increase:flags=lanczos" +
    ",crop=512:512,fps=" + fps + ",setsar=1,format=yuva420p";
}

function preferredSoundStickerSetting(duration) {
  if (duration > 15) return { fps: 8, quality: 45 };
  if (duration > 8) return { fps: 12, quality: 65 };
  return { fps: 15, quality: 65 };
}

async function mapWithConcurrency(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  });
  const settled = await Promise.allSettled(workers);
  const failed = settled.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return results;
}

async function measureSoundStickerBytesPerFrame(inputPath, dir, duration) {
  const windows = soundStickerSampleWindows(duration);
  const selection = windows.map(({ start, end }) =>
    "between(t," + start.toFixed(3) + "," + end.toFixed(3) + ")"
  ).join("+");
  const filter = "fps=" + SOUND_STICKER_SAMPLE_FPS +
    ",select='" + selection + "'" +
    ",setpts=N/(" + SOUND_STICKER_SAMPLE_FPS + "*TB)" +
    ",scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos" +
    ",pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0,format=yuva420p";

  return mapWithConcurrency(SOUND_STICKER_SAMPLE_QUALITY, 3, async (quality) => {
    const samplePath = join(dir, "sample-q" + quality + ".webp");
    await runProcess("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
      "-i", inputPath, "-t", String(duration),
      "-map", "0:v:0", "-an",
      "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn",
      "-vf", filter,
      "-c:v", "libwebp", "-lossless", "0", "-quality", String(quality),
      "-compression_level", "6", "-preset", "picture",
      "-loop", "0", "-f", "webp", samplePath,
    ]);
    try {
      const sample = await readFile(samplePath);
      if (!isAnimatedWebp(sample)) throw new Error("Sampel WebP tidak menghasilkan animasi yang valid.");
      return [quality, sample.length / countAnimatedFrames(sample)];
    } finally {
      await rm(samplePath, { force: true }).catch(() => {});
    }
  }).then((measurements) => Object.fromEntries(measurements));
}

function planSoundStickerEncoding({ duration, bytesPerFrame, budgetBytes }) {
  const allowedFps = SOUND_STICKER_FPS.filter((fps) => fps * duration <= SOUND_STICKER_MAX_FRAMES);
  const fpsOptions = allowedFps.length ? allowedFps : [SOUND_STICKER_FPS[SOUND_STICKER_FPS.length - 1]];
  const qualities = SOUND_STICKER_SAMPLE_QUALITY.filter((quality) => Number.isFinite(bytesPerFrame[quality]));
  const predict = (fps, quality) => Math.ceil(bytesPerFrame[quality] * fps * duration);

  for (const floor of [30, 12]) {
    for (const fps of fpsOptions) {
      for (const quality of qualities) {
        if (quality < floor) break;
        const predictedBytes = predict(fps, quality);
        if (predictedBytes <= budgetBytes) return { fps, quality, predictedBytes };
      }
    }
  }

  const fps = fpsOptions[fpsOptions.length - 1];
  for (const quality of qualities) {
    const predictedBytes = predict(fps, quality);
    if (predictedBytes <= budgetBytes) return { fps, quality, predictedBytes };
  }
  return {
    fps,
    quality: qualities[qualities.length - 1] ?? 6,
    predictedBytes: predict(fps, qualities[qualities.length - 1] ?? 6),
  };
}

function nextLighterSoundStickerSetting(current) {
  const lowerQuality = SOUND_STICKER_SAMPLE_QUALITY.find((quality) => quality < current.quality);
  const lowerFps = SOUND_STICKER_FPS.find((fps) => fps < current.fps);
  if (lowerQuality !== undefined && current.quality > 12) return { fps: current.fps, quality: lowerQuality };
  if (lowerFps !== undefined) return { fps: lowerFps, quality: current.quality };
  if (lowerQuality !== undefined) return { fps: current.fps, quality: lowerQuality };
  return null;
}

export async function toSoundSticker(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) throw new Error("Video kosong atau tidak valid.");
  const dir = await mkdtemp(join(tmpdir(), "skyverse-sound-sticker-"));
  const inputPath = join(dir, "input.mp4");
  const audioPath = join(dir, "audio.ogg");
  const outputPath = join(dir, "sticker.webp");
  try {
    await writeFile(inputPath, buffer);
    const probe = await runProcess("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", inputPath]);
    const metadata = JSON.parse(probe.stdout);
    const sourceDuration = Number(metadata.format?.duration);
    if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) throw new Error("Durasi video tidak dapat dibaca.");
    if (!metadata.streams?.some((stream) => stream.codec_type === "video")) throw new Error("Media tidak memiliki video.");
    const hasAudio = metadata.streams.some((stream) => stream.codec_type === "audio");
    if (!hasAudio) return { sticker: await toAnimatedSticker(buffer), audio: null, seconds: Math.min(sourceDuration, 6), trimmed: false };

    const seconds = Math.min(sourceDuration, 30);
    const maxStickerBytes = 500 * 1024;

    const encodeSticker = async ({ fps, quality }) => {
      await runProcess("ffmpeg", [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-i", inputPath, "-t", String(seconds),
        "-map", "0:v:0", "-an",
        "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn",
        "-vf", soundStickerFilter(fps),
        "-c:v", "libwebp", "-lossless", "0", "-quality", String(quality),
        "-compression_level", "6", "-preset", "picture",
        "-loop", "0", "-f", "webp", outputPath,
      ]);
      const candidate = await readFile(outputPath);
      if (!isAnimatedWebp(candidate)) throw new Error("FFmpeg tidak menghasilkan animasi WebP yang valid.");
      return candidate;
    };

    let sticker = null;
    let selected = preferredSoundStickerSetting(seconds);
    let fullEncodes = 0;

    // Start with the reference encoder's duration-based 512px/FPS/quality profile.
    // If the real output exceeds WhatsApp's 500 KiB sticker budget, use measured
    // samples to select a lighter FPS/quality combination without shortening clips.
    sticker = await encodeSticker(selected);
    fullEncodes += 1;
    if (sticker.length > maxStickerBytes) sticker = null;

    if (!sticker) {
      const bytesPerFrame = await measureSoundStickerBytesPerFrame(inputPath, dir, seconds);
      let setting = planSoundStickerEncoding({
        duration: seconds,
        bytesPerFrame,
        budgetBytes: Math.floor(maxStickerBytes * SOUND_STICKER_BUDGET_RATIO),
      });

      while (setting && fullEncodes < SOUND_STICKER_MAX_FULL_ENCODES) {
        selected = setting;
        sticker = await encodeSticker(setting);
        fullEncodes += 1;
        if (sticker.length <= maxStickerBytes) break;
        sticker = null;
        setting = nextLighterSoundStickerSetting(setting);
      }
    }

    if (!sticker) {
      throw new Error("Video 30 detik penuh tidak muat dalam batas 500 KB meskipun FPS dan kualitas sudah dioptimalkan. Durasi tidak dipotong; coba video dengan gerakan lebih sederhana.");
    }

    await runProcess("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
      "-i", inputPath, "-t", String(seconds),
      "-map", "0:a:0", "-vn", "-map_metadata", "-1", "-map_chapters", "-1",
      "-c:a", "libopus", "-b:a", "64k", "-vbr", "on",
      "-application", "audio", "-frame_duration", "20",
      "-ar", "48000", "-ac", "1", "-f", "ogg", audioPath,
    ]);
    const audio = await readFile(audioPath);
    if (audio.length < 100 || audio.subarray(0, 4).toString("ascii") !== "OggS") throw new Error("Audio Opus hasil konversi tidak valid.");
    if (audio.length > 950 * 1024) throw new Error("Audio hasil kompresi melewati batas ukuran sound sticker.");
    return {
      sticker,
      audio,
      seconds,
      trimmed: sourceDuration > seconds + 0.25,
      fps: selected?.fps ?? null,
      quality: selected?.quality ?? null,
      stickerBytes: sticker.length,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}


// Dedicated legacy profile for the ordinary .sticker command. Keep separate from .sch.
const STICKER_COMMAND_SAMPLE_FPS = 10;
const STICKER_COMMAND_QUALITIES = [82, 76, 70, 64, 58, 52, 46, 40, 35, 30];
const STICKER_COMMAND_FPS = [15, 12, 10, 8, 6, 5, 4, 3, 2];
const STICKER_COMMAND_MAX_FRAMES = 180;
const STICKER_COMMAND_BUDGET = 470 * 1024;
const STICKER_COMMAND_MAX_ENCODINGS = 60;

function stickerCommandSampleWindows(duration) {
  const windowSeconds = Math.min(1, duration);
  if (duration <= 3) return [{ start: 0, end: duration }];
  return Array.from({ length: 3 }, (_, index) => {
    const start = ((duration - windowSeconds) * (index + 0.5)) / 3;
    return { start, end: start + windowSeconds };
  });
}

function stickerCommandFilter(fps) {
  return 'fps=' + fps + ',scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=yuva420p';
}

async function measureStickerCommandBytesPerFrame(inputPath, dir, duration) {
  const windows = stickerCommandSampleWindows(duration);
  const selection = windows.map(({ start, end }) => 'between(t,' + start.toFixed(3) + ',' + end.toFixed(3) + ')').join('+');
  const filter = 'fps=' + STICKER_COMMAND_SAMPLE_FPS + ",select='" + selection + "',setpts=N/(" + STICKER_COMMAND_SAMPLE_FPS + '*TB),scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=yuva420p';
  return mapWithConcurrency(STICKER_COMMAND_QUALITIES, 3, async (quality) => {
    const samplePath = join(dir, 'sticker-sample-q' + quality + '.webp');
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', inputPath, '-t', String(duration),
      '-map', '0:v:0', '-an',
      '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn',
      '-vf', filter,
      '-c:v', 'libwebp', '-lossless', '0', '-quality', String(quality),
      '-compression_level', '6', '-preset', 'picture',
      '-loop', '0', '-f', 'webp', samplePath,
    ]);
    try {
      const sample = await readFile(samplePath);
      if (!isAnimatedWebp(sample)) throw new Error('Sampel WebP tidak menghasilkan animasi yang valid.');
      return [quality, sample.length / countAnimatedFrames(sample)];
    } finally {
      await rm(samplePath, { force: true }).catch(() => {});
    }
  }).then((measurements) => Object.fromEntries(measurements));
}

function planStickerCommandEncoding({ duration, bytesPerFrame }) {
  const fpsOptions = STICKER_COMMAND_FPS.filter((fps) => fps * duration <= STICKER_COMMAND_MAX_FRAMES);
  const allowedFps = fpsOptions.length ? fpsOptions : [STICKER_COMMAND_FPS[STICKER_COMMAND_FPS.length - 1]];
  for (const fps of allowedFps) {
    for (const quality of STICKER_COMMAND_QUALITIES) {
      const measured = bytesPerFrame[quality];
      if (!Number.isFinite(measured)) continue;
      const predictedBytes = Math.ceil(measured * fps * duration * 1.08 + 2048);
      if (predictedBytes <= STICKER_COMMAND_BUDGET) return { fps, quality, predictedBytes, duration };
    }
  }
  return { fps: allowedFps[0], quality: STICKER_COMMAND_QUALITIES[STICKER_COMMAND_QUALITIES.length - 1], predictedBytes: Infinity, duration };
}

function nextStickerCommandEncoding(current) {
  const qualityIndex = STICKER_COMMAND_QUALITIES.indexOf(current.quality);
  const nextQuality = STICKER_COMMAND_QUALITIES[qualityIndex + 1];
  if (nextQuality !== undefined) {
    return { fps: current.fps, quality: nextQuality, duration: current.duration };
  }

  const lowerFps = STICKER_COMMAND_FPS.find((fps) =>
    fps < current.fps && fps * current.duration <= STICKER_COMMAND_MAX_FRAMES
  );
  if (lowerFps !== undefined) {
    // Once every quality at this FPS has failed, reduce frame rate and retry
    // from the best quality. This avoids exhausting the retry budget at one FPS.
    return {
      fps: lowerFps,
      quality: STICKER_COMMAND_QUALITIES[0],
      duration: current.duration,
    };
  }
  return null;
}

export async function toSoundStickerForStickerCommand(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) throw new Error('Video kosong atau tidak valid.');
  const dir = await mkdtemp(join(tmpdir(), 'skyverse-sticker-command-'));
  const inputPath = join(dir, 'input.mp4');
  const audioPath = join(dir, 'audio.ogg');
  try {
    await writeFile(inputPath, buffer);
    const probe = await runProcess('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', inputPath]);
    const metadata = JSON.parse(probe.stdout);
    const sourceDuration = Number(metadata.format?.duration);
    if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) throw new Error('Durasi video tidak dapat dibaca.');
    if (!metadata.streams?.some((stream) => stream.codec_type === 'video')) throw new Error('Media tidak memiliki video.');
    const hasAudio = metadata.streams.some((stream) => stream.codec_type === 'audio');
    if (!hasAudio) return { sticker: await toAnimatedSticker(buffer), audio: null, seconds: Math.min(sourceDuration, 6), trimmed: false };
    const seconds = Math.min(sourceDuration, 30);
    const encodeSticker = async ({ fps, quality }) => {
      const outputPath = join(dir, 'sticker-' + fps + 'fps-q' + quality + '.webp');
      await runProcess('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', inputPath, '-t', String(seconds),
        '-map', '0:v:0', '-an',
        '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn',
        '-vf', stickerCommandFilter(fps),
        '-c:v', 'libwebp', '-lossless', '0', '-quality', String(quality),
        '-compression_level', '6', '-preset', 'picture',
        '-loop', '0', '-f', 'webp', outputPath,
      ]);
      const candidate = await readFile(outputPath);
      if (!isAnimatedWebp(candidate)) throw new Error('FFmpeg tidak menghasilkan animasi WebP yang valid.');
      return candidate;
    };
    const bytesPerFrame = await measureStickerCommandBytesPerFrame(inputPath, dir, seconds);
    let setting = planStickerCommandEncoding({ duration: seconds, bytesPerFrame });
    let sticker = null;
    let encodings = 0;
    while (setting && encodings < STICKER_COMMAND_MAX_ENCODINGS) {
      sticker = await encodeSticker(setting);
      encodings += 1;
      if (sticker.length <= MAX_ANIMATED_STICKER_BYTES) break;
      sticker = null;
      setting = nextStickerCommandEncoding(setting);
    }
    if (!sticker) {
      throw new Error(
        'Video masih melewati batas 500 KB setelah semua kombinasi kualitas dan FPS dicoba hingga 2 FPS pada kanvas 512×512. Resolusi tidak diperkecil secara ekstrem; coba video yang lebih singkat atau gerakannya lebih sederhana.'
      );
    }
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', inputPath, '-t', String(seconds),
      '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-map_chapters', '-1',
      '-c:a', 'libopus', '-b:a', '32k', '-vbr', 'on',
      '-application', 'audio', '-frame_duration', '20',
      '-ar', '48000', '-ac', '1', '-f', 'ogg', audioPath,
    ]);
    const audio = await readFile(audioPath);
    if (audio.length < 100 || audio.subarray(0, 4).toString('ascii') !== 'OggS') throw new Error('Audio Opus hasil konversi tidak valid.');
    if (audio.length > 950 * 1024) throw new Error('Audio hasil kompresi melewati batas ukuran sound sticker.');
    return { sticker, audio, seconds, trimmed: sourceDuration > 30, fps: setting?.fps ?? null, quality: setting?.quality ?? null, stickerBytes: sticker.length };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
export { framesToAnimatedWebp as toAnimatedStickerFromFrames };
