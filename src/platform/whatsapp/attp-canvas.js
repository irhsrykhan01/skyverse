import { createCanvas } from 'canvas';
import { performance } from 'node:perf_hooks';

export const ATTP_MAX_TEXT_LENGTH = 120;
export const ATTP_FRAME_COUNT = 12;

function wrapText(context, text, maxWidth) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && context.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  if (line) lines.push(line);
  return lines.slice(0, 4);
}

export function attpFrameCount() {
  return ATTP_FRAME_COUNT;
}

let lastAttpRenderStats = Object.freeze({
  renderCount: 0,
  durationMs: null,
  frameCount: 0,
  outputBytes: 0,
  inputLength: 0,
  completedAt: null,
});

export function getAttpRenderStats() {
  return lastAttpRenderStats;
}

export function renderAttpFrames(value) {
  const startedAt = performance.now();
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!text) throw new Error('Masukkan teks untuk membuat stiker animasi.');
  if (text.length > ATTP_MAX_TEXT_LENGTH) throw new Error(`Teks ATTP maksimal ${ATTP_MAX_TEXT_LENGTH} karakter.`);

  const frames = [];
  for (let frame = 0; frame < ATTP_FRAME_COUNT; frame += 1) {
    const canvas = createCanvas(512, 512);
    const ctx = canvas.getContext('2d');
    const phase = (frame / ATTP_FRAME_COUNT) * Math.PI * 2;
    const scale = 1 + Math.sin(phase) * 0.045;
    const gradient = ctx.createLinearGradient(70, 80, 440, 430);
    gradient.addColorStop(0, '#65e7ff');
    gradient.addColorStop(0.5, '#a78bfa');
    gradient.addColorStop(1, '#ff79c6');

    ctx.save();
    ctx.translate(256, 256 + Math.sin(phase) * 5);
    ctx.scale(scale, scale);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    let fontSize = 76;
    let lines;
    do {
      ctx.font = `900 ${fontSize}px Sans`;
      lines = wrapText(ctx, text, 420);
      if (lines.every((line) => ctx.measureText(line).width <= 420) && lines.length <= 4) break;
      fontSize -= 4;
    } while (fontSize >= 32);

    const lineHeight = fontSize * 1.12;
    const startY = -((lines.length - 1) * lineHeight) / 2;
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(10, fontSize * 0.18);
    ctx.strokeStyle = '#24143f';
    ctx.shadowColor = 'rgba(0,0,0,.35)';
    ctx.shadowBlur = 18;
    lines.forEach((line, index) => {
      const y = startY + index * lineHeight;
      ctx.strokeText(line, 0, y);
      ctx.fillStyle = gradient;
      ctx.fillText(line, 0, y);
    });
    ctx.restore();
    frames.push(canvas.toBuffer('image/png'));
  }
  lastAttpRenderStats = Object.freeze({
    renderCount: lastAttpRenderStats.renderCount + 1,
    durationMs: Number((performance.now() - startedAt).toFixed(1)),
    frameCount: frames.length,
    outputBytes: frames.reduce((total, frame) => total + frame.length, 0),
    inputLength: text.length,
    completedAt: Date.now(),
  });
  return frames;
}
