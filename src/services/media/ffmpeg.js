import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { injectStickerExif } from './sticker-exif.js';

const MAX_STATIC_STICKER_BYTES = 100 * 1024;
const MAX_ANIMATED_STICKER_BYTES = 500 * 1024;
// Baileys documents a 30s / 1MB ceiling for sound-sticker audio.
// Animated sticker duration is not capped by Baileys' send API; keep a
// bounded 180-frame budget, which yields at most 6 FPS at 30 seconds.
export const MAX_ANIMATED_STICKER_SECONDS = 30;
export const MAX_SOUND_STICKER_AUDIO_SECONDS = 30;
export const SOUND_STICKER_AUDIO_TARGET_SECONDS = 29.5;
export const MAX_SOUND_STICKER_AUDIO_BYTES = 1_000_000;

export function soundStickerAudioSettings({ sourceDuration = 0, chatType = 'private', mode = 'inline' } = {}) {
  const destination = String(chatType ?? 'private').toLowerCase();
  const deliveryMode = mode === 'separate' ? 'separate' : 'inline';
  // Baileys reads the Ogg Opus stream and rejects durations over 30 seconds.
  // Keep 0.5s of headroom for packet/container timestamp rounding.
  const maxDuration = destination === 'channel' ? 10 : SOUND_STICKER_AUDIO_TARGET_SECONDS;
  const parsedDuration = Number(sourceDuration);
  const duration = Number.isFinite(parsedDuration) && parsedDuration > 0 ? Math.min(parsedDuration, maxDuration) : 0;
  const bitrate = duration <= 6 ? 48 : duration <= 15 ? 36 : duration <= 30 ? 32 : 24;
  return Object.freeze({
    chatType: destination,
    mode: deliveryMode,
    maxDuration,
    duration,
    bitrate: `${bitrate}k`,
    maxBytes: MAX_SOUND_STICKER_AUDIO_BYTES,
  });
}
const MAX_ANIMATED_FRAMES = 180;
const MAX_MEDIA_OUTPUT_BYTES = 50 * 1024 * 1024;
const MAX_TEMP_MEDIA_INPUT_BYTES = 200 * 1024 * 1024;
const MAX_BRATVID_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_BRATVID_TOTAL_FRAME_BYTES = 96 * 1024 * 1024;

const PROCESS_TIMEOUT_MS = 120_000;
const PROCESS_KILL_GRACE_MS = 2_000;
export const MEDIA_OPERATION_TIMEOUTS = Object.freeze({
  staticStickerMs: 45_000,
  animatedStickerMs: 90_000,
  soundStickerMs: 90_000,
  mediaDownloadMs: 45_000,
  mediaQueueWaitMs: 15_000,
});
const MAX_PROCESS_LOG_BYTES = 64 * 1024;
const MAX_ACTIVE_PROCESSES = 2;
const MAX_WAITING_PROCESSES = 16;
let activeProcesses = 0;
const processWaiters = [];

export function getMediaProcessStats() {
  return Object.freeze({
    active: activeProcesses,
    maxActive: MAX_ACTIVE_PROCESSES,
    waiting: processWaiters.length,
    maxWaiting: MAX_WAITING_PROCESSES,
  });
}

async function acquireProcessSlot({ waitTimeoutMs = 30_000 } = {}) {
  if (activeProcesses < MAX_ACTIVE_PROCESSES) {
    activeProcesses += 1;
    return;
  }
  if (processWaiters.length >= MAX_WAITING_PROCESSES) {
    throw new Error('Server sedang memproses terlalu banyak media. Coba lagi sebentar.');
  }

  await new Promise((resolve, reject) => {
    const waiter = {
      resolve: () => {
        clearTimeout(waiter.timer);
        resolve();
      },
      reject,
      timer: null,
    };
    waiter.timer = setTimeout(() => {
      const index = processWaiters.indexOf(waiter);
      if (index !== -1) processWaiters.splice(index, 1);
      reject(new Error('Antrean pemrosesan media terlalu lama. Coba lagi sebentar.'));
    }, Math.max(1, waitTimeoutMs));
    waiter.timer.unref?.();
    processWaiters.push(waiter);
  });
}

function releaseProcessSlot() {
  const next = processWaiters.shift();
  if (next) {
    next.resolve();
    return;
  }
  activeProcesses = Math.max(0, activeProcesses - 1);
}

function appendBounded(current, chunk) {
  const next = current + chunk.toString();
  return next.length > MAX_PROCESS_LOG_BYTES ? next.slice(-MAX_PROCESS_LOG_BYTES) : next;
}

export async function runProcess(command, args, {
  timeoutMs = PROCESS_TIMEOUT_MS,
  queueWaitTimeoutMs = 30_000,
  metricLabel = null,
  onMetrics,
} = {}) {
  const queuedAt = Date.now();
  let queueWaitMs = 0;
  const reportMetrics = (status, executionMs = 0) => {
    if (typeof onMetrics !== 'function') return;
    try {
      onMetrics(Object.freeze({
        command,
        label: typeof metricLabel === 'string' ? metricLabel : null,
        queueWaitMs,
        executionMs,
        totalMs: queueWaitMs + executionMs,
        status,
      }));
    } catch {}
  };

  try {
    await acquireProcessSlot({ waitTimeoutMs: queueWaitTimeoutMs });
    queueWaitMs = Math.max(0, Date.now() - queuedAt);
  } catch (error) {
    queueWaitMs = Math.max(0, Date.now() - queuedAt);
    reportMetrics('queue_failed');
    throw error;
  }

  return new Promise((resolve, reject) => {
    let child;
    let settled = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    let killTimer = null;
    const processStartedAt = Date.now();

    const timeout = setTimeout(() => {
      timedOut = true;
      child?.kill('SIGTERM');
      killTimer = setTimeout(() => child?.kill('SIGKILL'), PROCESS_KILL_GRACE_MS);
      killTimer.unref?.();
    }, timeoutMs);

    const finish = (callback, value, status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      const executionMs = Math.max(0, Date.now() - processStartedAt);
      releaseProcessSlot();
      reportMetrics(status, executionMs);
      callback(value);
    };

    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      finish(reject, new Error(command + ' tidak tersedia: ' + error.message), 'spawn_failed');
      return;
    }

    child.stdout.on('data', (chunk) => { stdout = appendBounded(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = appendBounded(stderr, chunk); });
    child.once('error', (error) => {
      finish(reject, new Error(command + ' tidak tersedia: ' + error.message), 'spawn_failed');
    });
    child.once('close', (code, signal) => {
      const out = stdout.trim();
      const err = stderr.trim();
      if (timedOut) {
        finish(reject, new Error(command + ' melewati batas waktu ' + Math.ceil(timeoutMs / 1000) + ' detik dan dihentikan.'), 'timeout');
        return;
      }
      if (code === 0) {
        finish(resolve, { stdout: out, stderr: err }, 'success');
        return;
      }
      finish(reject, new Error(command + ' gagal (' + (code ?? signal) + '): ' + (err || out || 'unknown error')), 'failed');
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

function describeByteLimit(maxBytes) {
  return maxBytes < 1024 * 1024
    ? `${Math.ceil(maxBytes / 1024)} KB`
    : `${Math.ceil(maxBytes / 1024 / 1024)} MB`;
}

function addOutputFileLimit(args, outputPath, maxBytes) {
  if (args.at(-1) !== outputPath) throw new Error('Output FFmpeg tidak berada pada posisi terakhir.');
  args.splice(args.length - 1, 0, '-fs', String(maxBytes + 1));
  return args;
}

async function readFileBounded(path, maxBytes, label) {
  const limit = describeByteLimit(maxBytes);
  const metadata = await stat(path);
  if (metadata.size > maxBytes) throw new Error(`${label} melewati batas ukuran ${limit}.`);
  const buffer = await readFile(path);
  if (buffer.length > maxBytes) throw new Error(`${label} melewati batas ukuran ${limit}.`);
  return buffer;
}

async function validateMediaOutput(path, label) {
  const result = await runProcess('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=format_name:stream=codec_type,codec_name',
    '-of', 'json',
    path,
  ], { timeoutMs: 20_000 });
  let metadata;
  try {
    metadata = JSON.parse(result.stdout);
  } catch {
    throw new Error(`${label} tidak memiliki metadata media yang valid.`);
  }
  if (!Array.isArray(metadata.streams) || metadata.streams.length === 0) {
    throw new Error(`${label} tidak memiliki stream media yang valid.`);
  }
  return metadata;
}

// Remux the original video into a short, metadata-free Matroska clip before
// sticker encoding. Stream copy avoids an extra lossy video encode.
export async function trimVideoFileForSticker(inputPath, outputPath, maxDuration = MAX_ANIMATED_STICKER_SECONDS) {
  const duration = Math.max(0.1, Math.min(MAX_ANIMATED_STICKER_SECONDS, Number(maxDuration) || MAX_ANIMATED_STICKER_SECONDS));
  await rm(outputPath, { force: true }).catch(() => {});
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', inputPath,
    '-map', '0:v:0', '-an', '-sn', '-dn', '-t', String(duration),
    '-map_metadata', '-1', '-map_chapters', '-1', '-c:v', 'copy',
    '-avoid_negative_ts', 'make_zero', '-f', 'matroska', outputPath];
  addOutputFileLimit(args, outputPath, MAX_TEMP_MEDIA_INPUT_BYTES);
  await runProcess('ffmpeg', args, { timeoutMs: 25_000, queueWaitTimeoutMs: MEDIA_OPERATION_TIMEOUTS.mediaQueueWaitMs });
  const metadata = await validateMediaOutput(outputPath, 'Video hasil pemotongan sticker');
  if (!metadata.streams.some((stream) => stream.codec_type === 'video')) throw new Error('Video hasil pemotongan tidak memiliki stream video.');
  const probe = await runProcess('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', outputPath], { timeoutMs: 10_000 });
  const actualDuration = Number(JSON.parse(probe.stdout).format?.duration);
  if (!Number.isFinite(actualDuration) || actualDuration <= 0 || actualDuration > duration + 0.12) {
    throw new Error('Video hasil pemotongan masih melewati batas durasi sticker WhatsApp.');
  }
  const outputSize = (await stat(outputPath)).size;
  if (outputSize > MAX_TEMP_MEDIA_INPUT_BYTES) throw new Error('Video hasil pemotongan melewati batas temporary storage 200 MB.');
  return { duration: actualDuration, size: outputSize };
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

async function withTempMedia(input, outputExtension, buildArgs, maxOutputBytes = MAX_MEDIA_OUTPUT_BYTES, processOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'skyverse-media-'));
  const inputPath = join(dir, 'input.bin');
  const outputPath = join(dir, `output${outputExtension}`);
  try {
    if (!Buffer.isBuffer(input) || input.length < 16) throw new Error('Input media kosong atau tidak valid.');
    if (input.length > MAX_TEMP_MEDIA_INPUT_BYTES) {
      throw new Error('Input media melewati batas pemrosesan sementara 200 MB.');
    }
    await writeFile(inputPath, input);
    const args = buildArgs(inputPath, outputPath);
    addOutputFileLimit(args, outputPath, maxOutputBytes);
    await runProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], processOptions);
    const output = await readFileBounded(outputPath, maxOutputBytes, 'Hasil konversi media');
    if (output.length < 16) throw new Error('FFmpeg tidak menghasilkan output yang valid.');
    await validateMediaOutput(outputPath, 'Hasil konversi media');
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
    const frame = await readFileBounded(framePath, MAX_ANIMATED_STICKER_BYTES, 'Frame WebP');
    if (!isWebp(frame)) throw new Error(`Frame WebP ${index} hasil ekstraksi tidak valid.`);
    frames.push(framePath);
  }
  return frames;
}

async function animatedWebpToVideo(buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'skyverse-animated-webp-'));
  const inputPath = join(dir, 'animated.webp');
  const outputPath = join(dir, 'output.mp4');
  try {
    if (!isAnimatedWebp(buffer)) throw new Error('Input bukan sticker WebP bergerak yang valid.');
    const frameCount = countAnimatedFrames(buffer);
    if (frameCount < 2) throw new Error('Sticker tidak memiliki frame animasi yang cukup untuk dijadikan video.');
    await writeFile(inputPath, buffer);

    // Fast path: FFmpeg decodes animated WebP directly instead of starting
    // webpmux once for every frame.
    try {
      const args = [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', inputPath,
        '-map', '0:v:0', '-an',
        '-frames:v', String(frameCount),
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=fast_bilinear,format=yuv420p',
        '-vsync', '0',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
        '-movflags', '+faststart', '-pix_fmt', 'yuv420p',
        '-f', 'mp4', outputPath,
      ];
      addOutputFileLimit(args, outputPath, MAX_MEDIA_OUTPUT_BYTES);
      await runProcess('ffmpeg', args);
      const output = await readFileBounded(outputPath, MAX_MEDIA_OUTPUT_BYTES, 'Video hasil ekstraksi WebP');
      if (output.length < 1024) throw new Error('Video hasil ekstraksi WebP kosong atau terlalu kecil.');
      await validateMediaOutput(outputPath, 'Video hasil ekstraksi WebP');
      return output;
    } catch (fastPathError) {
      // Compatibility fallback for FFmpeg builds without animated-WebP decode.
      await rm(outputPath, { force: true }).catch(() => {});
      try {
        const frames = await extractAnimatedFrames(buffer, dir);
        const args = [
          '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
          '-framerate', '30', '-i', join(dir, 'frame-%04d.webp'),
          '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=fast_bilinear,format=yuv420p',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
          '-movflags', '+faststart', '-frames:v', String(frames.length),
          '-pix_fmt', 'yuv420p', '-f', 'mp4', outputPath,
        ];
        addOutputFileLimit(args, outputPath, MAX_MEDIA_OUTPUT_BYTES);
        await runProcess('ffmpeg', args);
        const output = await readFileBounded(outputPath, MAX_MEDIA_OUTPUT_BYTES, 'Video hasil ekstraksi WebP');
        if (output.length < 1024) throw new Error('Video hasil ekstraksi WebP kosong atau terlalu kecil.');
        await validateMediaOutput(outputPath, 'Video hasil ekstraksi WebP');
        return output;
      } catch (fallbackError) {
        throw new Error(`Konversi WebP animasi gagal. Jalur cepat: ${fastPathError.message}. Jalur kompatibilitas: ${fallbackError.message}.`);
      }
    }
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
    const frame = await readFileBounded(framePath, MAX_ANIMATED_STICKER_BYTES, 'Frame WebP');
    if (!isWebp(frame)) throw new Error('Frame pertama WebP tidak valid.');
    return frame;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function isSupportedImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return false;
  return buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    || buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    || (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP')
    || ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'));
}

export function bratVidFrameRate(frameCount) {
  const count = Number(frameCount);
  if (!Number.isInteger(count) || count < 2 || count > MAX_ANIMATED_FRAMES) {
    throw new Error(`Jumlah frame BratVid harus antara 2 dan ${MAX_ANIMATED_FRAMES}.`);
  }
  // Keep the frame sequence bounded; duration is determined by the source FPS.
  return Math.max(12, Math.min(30, Math.ceil(count / 10)));
}

async function framesToAnimatedWebp(frames) {
  if (!Array.isArray(frames) || frames.length < 2) throw new Error('Minimal 2 frame diperlukan untuk BratVid.');
  if (frames.length > MAX_ANIMATED_FRAMES) throw new Error(`Frame animasi terlalu banyak (maksimal ${MAX_ANIMATED_FRAMES}).`);

  const dir = await mkdtemp(join(tmpdir(), 'skyverse-bratvid-'));
  try {
    let totalFrameBytes = 0;
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index];
      if (!isSupportedImageBuffer(frame)) {
        throw new Error(`Frame BratVid ${index + 1} bukan gambar PNG, JPEG, WebP, atau GIF yang valid. Periksa respons API Brat.`);
      }
      if (frame.length > MAX_BRATVID_FRAME_BYTES) {
        throw new Error(`Frame BratVid ${index + 1} melewati batas input 8 MB.`);
      }
      const inputPath = join(dir, `source-${String(index + 1).padStart(4, '0')}.input`);
      const normalizedPath = join(dir, `frame-${String(index + 1).padStart(4, '0')}.png`);
      await writeFile(inputPath, frame);
      await runProcess('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', inputPath,
        '-frames:v', '1',
        '-vf', `${scaleFilter()},format=rgba`,
        '-f', 'image2', normalizedPath,
      ]);
      const normalized = await readFileBounded(normalizedPath, MAX_BRATVID_FRAME_BYTES, `Frame BratVid ${index + 1}`);
      totalFrameBytes += normalized.length;
      if (totalFrameBytes > MAX_BRATVID_TOTAL_FRAME_BYTES) {
        throw new Error('Total frame BratVid melewati batas temporary storage 96 MB.');
      }
      if (!normalized.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        throw new Error(`Normalisasi frame BratVid ${index + 1} gagal menghasilkan PNG yang valid.`);
      }
    }

    const outputPath = join(dir, 'bratvid.webp');
    const fps = bratVidFrameRate(frames.length);
    const qualities = [85, 80, 75, 70, 65, 60, 55, 50, 45, 40, 35];
    let lastOversizeBytes = 0;

    for (const quality of qualities) {
      await rm(outputPath, { force: true }).catch(() => {});
      const args = [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-framerate', String(fps),
        '-i', join(dir, 'frame-%04d.png'),
        '-t', '10',
        '-frames:v', String(frames.length),
        '-vf', 'format=rgba',
        '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(quality),
        '-compression_level', '6', '-loop', '0', '-an', '-f', 'webp',
        outputPath,
      ];
      addOutputFileLimit(args, outputPath, MAX_ANIMATED_STICKER_BYTES);
      await runProcess('ffmpeg', args);
      const size = await stat(outputPath).then((item) => item.size).catch(() => 0);
      if (!size) throw new Error('FFmpeg tidak menghasilkan file BratVid.');
      if (size > MAX_ANIMATED_STICKER_BYTES) {
        lastOversizeBytes = size;
        continue;
      }
      const output = await readFileBounded(outputPath, MAX_ANIMATED_STICKER_BYTES, 'BratVid');
      if (output.length < 16 || !isAnimatedWebp(output)) throw new Error('FFmpeg tidak menghasilkan WebP animasi yang valid.');
      await validateMediaOutput(outputPath, 'Sticker animasi');
      return output;
    }

    throw new Error(`BratVid tidak muat dalam batas 500 KB pada resolusi 512x512 dan ${fps} FPS (hasil terakhir ${Math.ceil(lastOversizeBytes / 1024)} KB). Coba teks lebih singkat.`);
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
function stickerSquareFilter(size = 512) { const dimension = Math.max(128, Math.min(512, Math.floor(Number(size) || 512))); return `scale=${dimension}:${dimension}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=${dimension}:${dimension}:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=yuva420p`; }
function throwOversize(buffer, limit, kind) { if (buffer.length > limit) throw new Error(`${kind} melewati batas ukuran ${describeByteLimit(limit)} (${Math.ceil(buffer.length / 1024)} KB).`); return buffer; }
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

export function gifSettings({ fps = 12, width = 480, maxDuration = 10 } = {}) {
  const safeFps = Math.max(5, Math.min(15, Math.floor(Number(fps) || 12)));
  const safeWidth = Math.max(160, Math.min(640, Math.floor(Number(width) || 480)));
  const safeDuration = Math.max(1, Math.min(10, Number(maxDuration) || 10));
  return { fps: safeFps, width: safeWidth, maxDuration: safeDuration };
}

export function compressionSettings({ maxDuration = 90, maxWidth = 1280, crf = 30 } = {}) {
  return {
    maxDuration: Math.max(1, Math.min(90, Number(maxDuration) || 90)),
    maxWidth: Math.max(320, Math.min(1920, Math.floor(Number(maxWidth) || 1280))),
    crf: Math.max(24, Math.min(36, Math.floor(Number(crf) || 30))),
  };
}

export function toGif(buffer, options = {}) {
  const settings = gifSettings(options);
  return withTempMedia(buffer, '.gif', (input, output) => [
    '-i', input, '-t', String(settings.maxDuration),
    '-filter_complex',
    `[0:v]fps=${settings.fps},scale=${settings.width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a[out]`,
    '-map', '[out]', '-an', '-loop', '0', '-f', 'gif', output,
  ], 12 * 1024 * 1024);
}

/**
 * Prepare a WhatsApp-compatible GIF playback payload.
 * WhatsApp represents looping GIFs as silent MP4 video messages with gifPlayback.
 */
export function toGifPlayback(buffer, options = {}) {
  const settings = gifSettings(options);
  return withTempMedia(buffer, '.mp4', (input, output) => [
    '-i', input,
    '-t', String(settings.maxDuration),
    '-map', '0:v:0',
    '-vf', `fps=${settings.fps},scale=${settings.width}:-2:flags=lanczos,setsar=1,format=yuv420p`,
    '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25',
    '-movflags', '+faststart', '-pix_fmt', 'yuv420p', '-f', 'mp4', output,
  ], 20 * 1024 * 1024);
}

export function compressionProfiles({ maxWidth = 1280, crf = 30 } = {}) {
  const width = Math.max(320, Math.min(1920, Math.floor(Number(maxWidth) || 1280)));
  const quality = Math.max(24, Math.min(36, Math.floor(Number(crf) || 30)));
  const widths = [...new Set([width, Math.min(width, 960), Math.min(width, 720), Math.min(width, 480)])];
  const profiles = [];
  for (const candidateCrf of [...new Set([quality, Math.min(36, quality + 3), 36])]) {
    profiles.push({ maxWidth: width, crf: candidateCrf });
  }
  for (const candidateWidth of widths.slice(1)) {
    profiles.push({ maxWidth: candidateWidth, crf: 36 });
  }
  return profiles;
}

export async function toCompress(buffer, {
  sourceType = 'video',
  maxOutputBytes = 20 * 1024 * 1024,
  ...options
} = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) throw new Error('Input media kosong atau tidak valid.');
  const safeMaxOutputBytes = Math.max(1024 * 1024, Math.min(100 * 1024 * 1024, Math.floor(Number(maxOutputBytes) || 20 * 1024 * 1024)));
  const settings = compressionSettings(options);
  if (sourceType === 'image') {
    return withTempMedia(buffer, '.jpg', (input, output) => [
      '-i', input,
      '-vf', `scale='min(${settings.maxWidth},iw)':-2:flags=lanczos`,
      '-frames:v', '1', '-map_metadata', '-1',
      '-c:v', 'mjpeg', '-q:v', '5', '-f', 'image2', output,
    ], safeMaxOutputBytes);
  }
  if (sourceType !== 'video') throw new Error('compress hanya mendukung gambar atau video.');

  let lastError = null;
  for (const profile of compressionProfiles(settings)) {
    try {
      const output = await withTempMedia(buffer, '.mp4', (input, path) => [
        '-i', input, '-t', String(settings.maxDuration),
        '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', `scale='min(${profile.maxWidth},iw)':-2:flags=lanczos,setsar=1,format=yuv420p`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(profile.crf),
        '-c:a', 'aac', '-b:a', '96k', '-ar', '44100', '-ac', '2',
        '-movflags', '+faststart', '-pix_fmt', 'yuv420p', '-f', 'mp4', path,
      ], safeMaxOutputBytes);
      if (output.length < buffer.length || buffer.length <= safeMaxOutputBytes) return output.length < buffer.length ? output : buffer;
    } catch (error) {
      lastError = error;
      if (!/melewati batas ukuran/i.test(error?.message ?? '')) throw error;
    }
  }
  if (buffer.length <= safeMaxOutputBytes) return buffer;
  throw new Error(`Video tetap melewati target ukuran ${describeByteLimit(safeMaxOutputBytes)} setelah seluruh profil kompresi dicoba. ${lastError?.message ?? ''}`.trim());
}
export function toMp3(buffer) { return withTempMedia(buffer, '.mp3', (input, output) => ['-i', input, '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-ar', '44100', '-ac', '2', '-b:a', '192k', '-id3v2_version', '3', '-write_xing', '0', '-f', 'mp3', output]); }
export async function toImage(buffer) { const source = isAnimatedWebp(buffer) ? await animatedWebpToFirstFrame(buffer) : buffer; return withTempMedia(source, '.jpg', (input, output) => ['-i', input, '-frames:v', '1', '-map_metadata', '-1', '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2', output]); }
export async function toVideo(buffer, { sourceType = 'sticker', animated = false, videoNote = false, maxDuration = 60 } = {}) { if (videoNote) return videoToVideoNote(buffer, { maxDuration }); if (sourceType !== 'sticker') throw new Error('tovideo hanya mendukung sticker bergerak.'); if (!isAnimatedWebp(buffer)) { if (!animated) throw new Error('tovideo hanya menerima sticker bergerak.'); throw new Error('Sticker ditandai bergerak tetapi WebP tidak berisi frame animasi yang valid.'); } return animatedWebpToVideo(buffer); }
export function toVoiceNote(buffer) { return withTempMedia(buffer, '.ogg', (input, output) => ['-i', input, '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-vbr', 'on', '-application', 'voip', '-frame_duration', '20', '-avoid_negative_ts', 'make_zero', '-f', 'ogg', output]); }
export function toHd(buffer, { scale = 2 } = {}) { const multiplier = Number(scale); if (![2, 4].includes(multiplier)) throw new Error('HD hanya mendukung scale 2x atau 4x.'); return withTempMedia(buffer, '.jpg', (input, output) => ['-i', input, '-vf', `scale=iw*${multiplier}:ih*${multiplier}:flags=lanczos,format=yuv420p`, '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '2', '-f', 'image2', output]); }
function wrapMemeText(value, maxChars = 20) { const words = String(value).trim().toUpperCase().split(/\s+/).filter(Boolean); const lines = []; let line = ''; for (const word of words) { const next = line ? `${line} ${word}` : word; if (line && next.length > maxChars) { lines.push(line); line = word; } else line = next; } if (line) lines.push(line); return lines.join('\\n'); }
function memeTextFilter(text, position) { const wrapped = escapeDrawtext(wrapMemeText(text)); const y = position === 'top' ? '24' : 'h-text_h-24'; return `drawtext=font='DejaVu Sans\\:style=Bold':text='${wrapped}':fontcolor=white:fontsize=56:borderw=7:bordercolor=black:x=(w-text_w)/2:y=${y}:line_spacing=4`; }
export function toSmeme(buffer, { top = '', bottom = '' } = {}) { const filters = []; if (top) filters.push(memeTextFilter(top, 'top')); if (bottom) filters.push(memeTextFilter(bottom, 'bottom')); if (!filters.length) throw new Error('Teks meme tidak boleh kosong.'); return withTempMedia(buffer, '.webp', (input, output) => ['-i', input, '-vf', `${stickerSquareFilter()},${filters.join(',')}`, '-frames:v', '1', '-map_metadata', '-1', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '70', '-compression_level', '4', '-preset', 'picture', '-an', '-f', 'webp', output], MAX_STATIC_STICKER_BYTES).then(async (output) => throwOversize(await injectStickerExif(output), MAX_STATIC_STICKER_BYTES, 'Smeme sticker')); }
export async function toStickerWatermark(buffer, { pack = 'SkyVerse', author = 'SkyVerse Bot\nhttps://whatsapp.com/channel/0029VbDvKHfKGGGO3vvGMg0w' } = {}) { const output = await withTempMedia(buffer, '.webp', (input, path) => ['-i', input, '-vf', `${scaleFilter()},format=rgba`, '-frames:v', '1', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '75', '-preset', 'picture', '-f', 'webp', path]); return injectStickerExif(output, pack, author); }
export function staticStickerQualityProfiles() { return [90, 85, 80, 75, 70, 65, 60, 55]; }

export function staticStickerResolutionProfiles() { return [512, 384, 320, 256]; }

export async function toSticker(buffer) {
  let lastOversizeError = null;
  const deadline = Date.now() + MEDIA_OPERATION_TIMEOUTS.staticStickerMs;
  for (const size of staticStickerResolutionProfiles()) {
    for (const quality of staticStickerQualityProfiles()) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      try {
        const output = await withTempMedia(buffer, '.webp', (input, path) => [
          '-i', input, '-frames:v', '1', '-vf', stickerSquareFilter(size),
          '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(quality),
          '-compression_level', '6', '-preset', 'picture', '-an', '-f', 'webp', path,
        ], MAX_STATIC_STICKER_BYTES, {
          timeoutMs: Math.min(12_000, remainingMs),
          queueWaitTimeoutMs: Math.min(MEDIA_OPERATION_TIMEOUTS.mediaQueueWaitMs, remainingMs),
        });
        return throwOversize(await injectStickerExif(output), MAX_STATIC_STICKER_BYTES, 'Sticker');
      } catch (error) {
        if (!/melewati batas ukuran 100 KB/i.test(error.message)) throw error;
        lastOversizeError = error;
      }
    }
    if (Date.now() >= deadline) break;
  }
  throw new Error(`Sticker masih melebihi batas 100 KB setelah kompresi kualitas dan penyesuaian resolusi hingga 256x256 atau batas waktu 45 detik. ${lastOversizeError?.message ?? ''}`.trim());
}
export function frameRateForStickerDuration(duration, sourceFps = 30) {
  const safeDuration = Math.max(0.1, Math.min(
    MAX_ANIMATED_STICKER_SECONDS,
    Number(duration) || MAX_ANIMATED_STICKER_SECONDS,
  ));
  const parsedSourceFps = Number(sourceFps);
  const safeSourceFps = Number.isFinite(parsedSourceFps) && parsedSourceFps > 0
    ? Math.max(1, Math.min(60, Math.floor(parsedSourceFps)))
    : 30;
  return Math.max(1, Math.min(30, Math.floor(MAX_ANIMATED_FRAMES / safeDuration), safeSourceFps));
}

function readFrameRate(stream) {
  const value = stream?.avg_frame_rate && stream.avg_frame_rate !== '0/0'
    ? stream.avg_frame_rate : stream?.r_frame_rate;
  const [numerator, denominator] = String(value ?? '30/1').split('/').map(Number);
  return Number.isFinite(numerator) && Number.isFinite(denominator) && denominator > 0
    ? numerator / denominator : 30;
}

export function animatedStickerProfiles(duration = MAX_ANIMATED_STICKER_SECONDS, { sourceFps = 30 } = {}) {
  const safeDuration = Math.max(0.1, Math.min(
    MAX_ANIMATED_STICKER_SECONDS,
    Number(duration) || MAX_ANIMATED_STICKER_SECONDS,
  ));
  const baseFps = frameRateForStickerDuration(safeDuration, sourceFps);

  // Long clips need a deliberately small, bounded profile ladder. At 30s,
  // the 180-frame budget limits output to 6 FPS; lower resolution/quality
  // before attempting another expensive full render.
  if (safeDuration > 10) {
    return [
      { size: 384, fps: baseFps, quality: 52, compressionLevel: 3 },
      { size: 320, fps: Math.max(1, baseFps - 1), quality: 44, compressionLevel: 2 },
      { size: 256, fps: Math.max(1, baseFps - 2), quality: 36, compressionLevel: 1 },
    ];
  }

  const profiles = [90, 85, 80, 75, 70, 65, 60, 55, 50, 45, 40, 35, 30, 25, 20]
    .map((quality) => ({ size: 512, fps: baseFps, quality, compressionLevel: 4 }));
  for (const fps of [...new Set([baseFps - 2, baseFps - 4, baseFps - 6].map((value) => Math.max(1, value)))]) {
    profiles.push({ size: 512, fps, quality: 20, compressionLevel: 4 });
  }
  for (const size of [480, 420, 384, 320, 256]) {
    profiles.push({ size, fps: Math.max(1, Math.min(18, baseFps - 4)), quality: 20, compressionLevel: 4 });
  }
  return profiles;
}

export async function toAnimatedSticker(buffer, { maxDuration = MAX_ANIMATED_STICKER_SECONDS } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) throw new Error('Video kosong atau tidak valid.');
  const duration = Math.max(0.1, Math.min(MAX_ANIMATED_STICKER_SECONDS, Number(maxDuration) || MAX_ANIMATED_STICKER_SECONDS));
  const dir = await mkdtemp(join(tmpdir(), 'skyverse-animated-sticker-'));
  const inputPath = join(dir, 'source.bin');
  const trimmedPath = join(dir, 'trimmed.mkv');
  const outputPath = join(dir, 'sticker.webp');
  let lastOversizeError = null;
  const operationTimeoutMs = duration > 10 ? 90_000 : MEDIA_OPERATION_TIMEOUTS.animatedStickerMs;
  const deadline = Date.now() + operationTimeoutMs;
  try {
    await writeFile(inputPath, buffer);
    const fpsProbe = await runProcess('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=avg_frame_rate,r_frame_rate', '-of', 'json', inputPath,
    ], { timeoutMs: 10_000 });
    const sourceFps = readFrameRate(JSON.parse(fpsProbe.stdout).streams?.[0]);
    await trimVideoFileForSticker(inputPath, trimmedPath, duration);
    for (const profile of animatedStickerProfiles(duration, { sourceFps })) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      await rm(outputPath, { force: true }).catch(() => {});
      const args = [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', trimmedPath,
        '-t', String(duration), '-map', '0:v:0', '-an', '-sn', '-dn',
        '-map_metadata', '-1', '-map_chapters', '-1',
        '-vf', `fps=${profile.fps},${stickerSquareFilter(profile.size)},unsharp=5:5:0.45:5:5:0.0`,
        '-c:v', 'libwebp', '-lossless', '0', '-quality', String(profile.quality),
        '-compression_level', String(profile.compressionLevel ?? 4), '-preset', 'picture', '-loop', '0', '-f', 'webp', outputPath,
      ];
      addOutputFileLimit(args, outputPath, MAX_ANIMATED_STICKER_BYTES);
      try {
        await runProcess('ffmpeg', args, {
          timeoutMs: Math.min(duration > 10 ? 25_000 : 15_000, remainingMs),
          queueWaitTimeoutMs: Math.min(MEDIA_OPERATION_TIMEOUTS.mediaQueueWaitMs, remainingMs),
        });
        const output = await readFileBounded(outputPath, MAX_ANIMATED_STICKER_BYTES, 'Sticker animasi');
        if (!isWebp(output)) throw new Error('FFmpeg tidak menghasilkan WebP yang valid.');
        await validateMediaOutput(outputPath, 'Sticker animasi');
        const sticker = await injectStickerExif(output);
        if (sticker.length > MAX_ANIMATED_STICKER_BYTES) throw new Error('Sticker animasi melewati batas ukuran 500 KB setelah metadata EXIF ditambahkan.');
        return sticker;
      } catch (error) {
        if (/melewati batas ukuran 500 KB/i.test(error.message)) { lastOversizeError = error; continue; }
        if (/melewati batas waktu|antrean pemrosesan media terlalu lama/i.test(error.message)) { lastOversizeError = error; break; }
        throw error;
      }
    }
    throw new Error(`Pembuatan stiker animasi mencapai batas waktu/ukuran setelah pemotongan otomatis maksimal 30 detik. ${lastOversizeError?.message ?? ''}`.trim());
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
const SOUND_STICKER_MAX_BYTES = 500 * 1024;

// Keep visual duration independent from audio duration. The bounded ladder
// reduces frame rate before making the image very small, then lowers quality
// only as far as needed to fit the WhatsApp 500 KB WebP ceiling.
export function soundStickerProfiles(duration, { sourceFps = 30 } = {}) {
  const safeDuration = Math.max(0.1, Math.min(
    MAX_ANIMATED_STICKER_SECONDS,
    Number(duration) || MAX_ANIMATED_STICKER_SECONDS,
  ));
  const baseFps = Math.max(1, Math.min(
    12,
    frameRateForStickerDuration(safeDuration, sourceFps),
  ));
  return [
    { size: 320, fps: baseFps, quality: 40, compressionLevel: 0, mode: 'fast' },
    { size: 256, fps: Math.max(1, Math.min(9, baseFps)), quality: 28, compressionLevel: 0, mode: 'fallback' },
    { size: 224, fps: Math.max(1, Math.min(7, baseFps)), quality: 22, compressionLevel: 0, mode: 'emergency' },
    { size: 224, fps: Math.max(1, Math.min(5, baseFps)), quality: 18, compressionLevel: 0, mode: 'detail' },
    { size: 192, fps: Math.max(1, Math.min(5, baseFps)), quality: 16, compressionLevel: 0, mode: 'efficient' },
    { size: 160, fps: Math.max(1, Math.min(4, baseFps)), quality: 14, compressionLevel: 0, mode: 'compact' },
    { size: 128, fps: Math.max(1, Math.min(3, baseFps)), quality: 11, compressionLevel: 0, mode: 'tiny' },
    { size: 128, fps: Math.max(1, Math.min(2, baseFps)), quality: 8, compressionLevel: 0, mode: 'minimum' },
  ];
}
export function selectSoundStickerProfileIndex({ sampleBytes, estimatedBytes, maxBytes }) {
  if (!Number.isFinite(sampleBytes) || sampleBytes <= 0) return 1;
  return Number.isFinite(estimatedBytes) && estimatedBytes <= maxBytes * 0.62 ? 0 : 1;
}

// Start with the sample-selected profile, then keep every lower-cost fallback
// reachable. In particular, a fast-profile selection must still reach emergency.
export function soundStickerProfileAttemptIndexes(selectedProfileIndex, profileCount = 8) {
  const count = Number.isInteger(profileCount) ? Math.max(0, profileCount) : 0;
  const requestedStart = Number.isInteger(selectedProfileIndex) ? selectedProfileIndex : 1;
  const start = Math.max(0, Math.min(requestedStart, count));
  return Array.from({ length: count - start }, (_, offset) => start + offset);
}

function soundStickerFilter(fps, size) {
  return [
    'scale=' + size + ':' + size + ':force_original_aspect_ratio=increase:flags=fast_bilinear',
    'crop=' + size + ':' + size,
    'fps=' + fps,
    'setsar=1',
    'format=yuva420p',
  ].join(',');
}

export async function encodeSoundStickerWebp(inputPath, outputPath, seconds, {
  maxBytes = SOUND_STICKER_MAX_BYTES,
  sourceFps = 30,
  buildInputArgs = () => ['-i', inputPath],
  onProcessMetrics,
} = {}) {
  const profiles = soundStickerProfiles(seconds, { sourceFps });
  const probePath = outputPath + '.probe.webp';
  const probeDuration = Math.min(0.75, seconds);
  const deadline = Date.now() + MEDIA_OPERATION_TIMEOUTS.soundStickerMs;
  let probeBytes = null;
  let estimatedBytes = null;
  let selectedProfileIndex = 1;
  let lastOutputBytes = 0;
  let fullRenderAttempts = 0;
  const renderResults = [];

  const render = async (profile, duration, targetPath, byteLimit, metricLabel, { recordResult = true } = {}) => {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error('Pemrosesan Sound Sticker melewati batas waktu total 90 detik.');
    }
    await rm(targetPath, { force: true }).catch(() => {});
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-filter_threads', '1',
      ...buildInputArgs(profile),
      '-t', String(duration),
      '-map', '0:v:0', '-an', '-sn', '-dn',
      '-map_metadata', '-1', '-map_chapters', '-1',
      '-vf', soundStickerFilter(profile.fps, profile.size),
      '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(profile.quality),
      '-compression_level', String(profile.compressionLevel),
      '-threads', '1',
      // FFmpeg -fs stops muxing at a packet/frame boundary and can leave a
      // truncated WebP just above byteLimit. Give each attempt bounded headroom
      // so we can measure the real encoded size before deciding to retry.
      '-loop', '0', '-fs', String(byteLimit * 2), '-f', 'webp', targetPath,
    ];

    try {
      await runProcess('ffmpeg', args, {
        timeoutMs: Math.min(duration > 10 ? 35_000 : 20_000, remainingMs),
        queueWaitTimeoutMs: Math.min(MEDIA_OPERATION_TIMEOUTS.mediaQueueWaitMs, remainingMs),
        metricLabel,
        onMetrics: onProcessMetrics,
      });
    } catch (error) {
      const size = await stat(targetPath).then((item) => item.size).catch(() => 0);
      if (size > byteLimit) {
        lastOutputBytes = size;
        if (recordResult) {
          renderResults.push({
            mode: profile.mode, size: profile.size, fps: profile.fps, quality: profile.quality,
            bytes: size, capped: size >= byteLimit * 2,
          });
        }
        return null;
      }
      throw error;
    }

    const size = await stat(targetPath).then((item) => item.size).catch(() => 0);
    lastOutputBytes = size;
    if (recordResult) {
      renderResults.push({
        mode: profile.mode, size: profile.size, fps: profile.fps, quality: profile.quality,
        bytes: size, capped: size >= byteLimit * 2,
      });
    }
    if (!size || size > byteLimit) return null;
    const output = await readFileBounded(targetPath, byteLimit, 'Sound sticker');
    if (!isAnimatedWebp(output)) {
      throw new Error('FFmpeg tidak menghasilkan animasi WebP yang valid.');
    }
    return output;
  };

  try {
    // Encode a short, low-resolution sample once. It selects the full-render
    // profile before the complete clip is encoded; it never triggers a quality ladder.
    const sampleLimit = Math.max(
      96 * 1024,
      Math.min(
        256 * 1024,
        Math.ceil((maxBytes * probeDuration / seconds) * 3),
      ),
    );
    try {
      const sample = await render(
        profiles[0],
        probeDuration,
        probePath,
        sampleLimit,
        'sound-sticker-visual-sample',
        { recordResult: false },
      );
      if (sample) {
        probeBytes = sample.length;
        estimatedBytes = Math.ceil((probeBytes / probeDuration) * seconds * 1.2);
        selectedProfileIndex = selectSoundStickerProfileIndex({ sampleBytes: probeBytes, estimatedBytes, maxBytes });
      } else {
        // A failed sample is inconclusive: try normal fallback before emergency quality.
        selectedProfileIndex = selectSoundStickerProfileIndex({ sampleBytes: null, estimatedBytes: null, maxBytes });
      }
    } finally {
      await rm(probePath, { force: true }).catch(() => {});
    }

    // The sample is only a starting estimate. Full-clip motion can be more
    // complex than the first 750ms, so retain the complete bounded fallback
    // ladder while the shared 90-second deadline remains in force.
    for (const index of soundStickerProfileAttemptIndexes(selectedProfileIndex, profiles.length)) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      fullRenderAttempts += 1;
      const sticker = await render(
        profiles[index],
        seconds,
        outputPath,
        maxBytes,
        'sound-sticker-visual-full-' + profiles[index].mode,
      );
      if (sticker) {
        return {
          sticker,
          profile: profiles[index],
          probeBytes,
          estimatedBytes,
          attempts: fullRenderAttempts,
          selectedProfileIndex,
          lastOutputBytes,
        };
      }
    }
  } finally {
    await rm(probePath, { force: true }).catch(() => {});
  }

  throw new Error(
    'Sound Sticker belum muat dalam batas 500 KB setelah maksimal ' + profiles.length + ' render adaptif '
    + '('
    + (probeBytes !== null ? 'sample 750ms=' + Math.ceil(probeBytes / 1024) + ' KB (estimasi saja); ' : '')
    + (renderResults.length
      ? 'hasil penuh: ' + renderResults.map((item) =>
        item.mode + ' ' + item.size + 'px/' + item.fps + 'fps/q' + item.quality
        + '=' + Math.ceil(item.bytes / 1024) + ' KB' + (item.capped ? '+' : ''),
      ).join(', ')
      : 'belum ada hasil render penuh')
    + '). '
    + 'Audio tidak diubah. Coba video dengan durasi visual lebih pendek bila profil minimum masih tidak cukup.',
  );
}

export async function toSoundSticker(buffer, { chatType = "private", separateAudio = false } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) throw new Error("Video kosong atau tidak valid.");
  const dir = await mkdtemp(join(tmpdir(), "skyverse-sound-sticker-"));
  const inputPath = join(dir, "input.bin");
  const stickerInputPath = join(dir, "sticker-source.mkv");
  const audioPath = join(dir, "audio.ogg");
  const outputPath = join(dir, "sticker.webp");
  try {
    await writeFile(inputPath, buffer);
    const probe = await runProcess("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration:stream=codec_type,duration,avg_frame_rate,r_frame_rate",
      "-of", "json", inputPath,
    ]);
    const metadata = JSON.parse(probe.stdout);
    const sourceDuration = Number(metadata.format?.duration);
    if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) throw new Error("Durasi video tidak dapat dibaca.");
    const videoStream = metadata.streams?.find((stream) => stream.codec_type === "video");
    const audioStream = metadata.streams?.find((stream) => stream.codec_type === "audio");
    if (!videoStream) throw new Error("Media tidak memiliki video.");
    const visualSourceDuration = Number(videoStream.duration) || sourceDuration;
    const audioSourceDuration = audioStream ? (Number(audioStream.duration) || sourceDuration) : 0;
    if (!audioStream) {
      const stickerSeconds = Math.min(visualSourceDuration, MAX_ANIMATED_STICKER_SECONDS);
      return {
        sticker: await toAnimatedSticker(buffer, { maxDuration: stickerSeconds }),
        audio: null,
        seconds: stickerSeconds,
        stickerSeconds,
        audioSeconds: 0,
        trimmed: visualSourceDuration > stickerSeconds + 0.25,
        stickerTrimmed: visualSourceDuration > stickerSeconds + 0.25,
        audioTrimmed: false,
      };
    }

    const stickerSeconds = Math.min(visualSourceDuration, MAX_ANIMATED_STICKER_SECONDS);
    const audioPolicy = soundStickerAudioSettings({
      sourceDuration: audioSourceDuration,
      chatType,
      mode: separateAudio ? "separate" : "inline",
    });
    await trimVideoFileForSticker(inputPath, stickerInputPath, stickerSeconds);

    const audioArgs = [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
      "-i", inputPath,
      "-map", "0:a:0", "-vn",
      "-t", String(audioPolicy.duration),
      "-af", "aresample=48000:async=1:first_pts=0,asetpts=PTS-STARTPTS",
      "-avoid_negative_ts", "make_zero",
      "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn",
      "-c:a", "libopus", "-b:a", audioPolicy.bitrate, "-vbr", "on",
      "-application", "voip", "-frame_duration", "20",
      "-ar", "48000", "-ac", "1", "-f", "ogg",
      "-fs", String(audioPolicy.maxBytes + 1), audioPath,
    ];
    const audioResultPromise = runProcess("ffmpeg", audioArgs)
      .then(async () => {
        const audio = await readFileBounded(audioPath, audioPolicy.maxBytes, "Audio sound sticker");
        if (audio.length < 100 || audio.subarray(0, 4).toString("ascii") !== "OggS") {
          throw new Error("Audio Opus hasil konversi tidak valid.");
        }
        return { audio };
      })
      .then((result) => ({ result }), (error) => ({ error }));

    let encoded = null;
    let encodeError = null;
    try {
      encoded = await encodeSoundStickerWebp(stickerInputPath, outputPath, stickerSeconds, {
        maxBytes: SOUND_STICKER_MAX_BYTES - 2048,
        audioDuration: audioPolicy.duration,
        sourceFps: readFrameRate(videoStream),
        buildInputArgs: () => ["-i", stickerInputPath],
      });
    } catch (error) {
      encodeError = error;
    }
    const audioResult = await audioResultPromise;
    if (encodeError) throw encodeError;
    if (audioResult.error) throw audioResult.error;

    const sticker = await injectStickerExif(encoded.sticker);
    if (sticker.length > SOUND_STICKER_MAX_BYTES) throw new Error("Sound sticker melewati batas 500 KB setelah metadata EXIF ditambahkan.");
    const audio = audioResult.result.audio;
    return {
      sticker,
      audio,
      seconds: audioPolicy.duration,
      stickerSeconds,
      audioSeconds: audioPolicy.duration,
      audioLimitSeconds: audioPolicy.maxDuration,
      audioBitrate: audioPolicy.bitrate,
      trimmed: audioSourceDuration > audioPolicy.duration + 0.25,
      stickerTrimmed: visualSourceDuration > stickerSeconds + 0.25,
      audioTrimmed: audioSourceDuration > audioPolicy.duration + 0.25,
      fps: encoded.profile.fps,
      quality: encoded.profile.quality,
      resolution: encoded.profile.size,
      stickerBytes: sticker.length,
      audioBytes: audio.length,
      probeBytes: encoded.probeBytes,
      estimatedStickerBytes: encoded.estimatedBytes,
      fullRenderAttempts: encoded.attempts,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function toAnimatedStickerFromFrames(frames) {
  return throwOversize(await injectStickerExif(await framesToAnimatedWebp(frames)), MAX_ANIMATED_STICKER_BYTES, 'Sticker animasi');
}
