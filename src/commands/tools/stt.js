import { mediaJobLimiter, MAX_AUDIO_BYTES, validateMedia } from '../../services/tools-media.js';

export function validateAudioDuration(media) {
  const seconds = Number(media?.message?.message?.audioMessage?.seconds ?? media?.node?.seconds);
  if (Number.isFinite(seconds) && seconds > 180) throw new Error('Durasi audio maksimal 180 detik.');
}
export async function transcribeGroq(buffer, mimetype, { apiKey, model = 'whisper-large-v3-turbo', fetchImpl = fetch } = {}) {
  if (!apiKey) return null;
  const form = new FormData();
  const extension = mimetype.includes('mpeg') ? 'mp3' : mimetype.includes('wav') ? 'wav' : mimetype.includes('mp4') ? 'm4a' : 'ogg';
  form.set('file', new Blob([buffer], { type: mimetype }), 'skyverse-audio.' + extension);
  form.set('model', model);
  form.set('response_format', 'json');
  const response = await fetchImpl('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST', headers: { authorization: 'Bearer ' + apiKey, accept: 'application/json' },
    body: form, signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw new Error('Groq STT gagal (HTTP ' + response.status + ').');
  const payload = await response.json();
  return String(payload?.text ?? '').trim() || null;
}
export const command = {
  name: 'stt', description: 'Mengubah audio atau voice note menjadi teks.', category: 'tools',
  usage: 'stt (reply/kirim audio atau VN)', examples: ['stt'], permission: 'user',
  minArgs: 0, maxArgs: 0, cooldown: 5000,
  async execute(ctx) {
    try {
      const result = await mediaJobLimiter.run(async () => {
        const media = validateMedia(await ctx.media.download(), 'audio', MAX_AUDIO_BYTES);
        validateAudioDuration(media);
        const key = String(process.env.GROQ_API_KEY ?? '').trim();
        if (!key) throw new Error('STT_PROVIDER_DISABLED');
        return transcribeGroq(media.buffer, media.mimetype, { apiKey: key, model: process.env.GROQ_STT_MODEL });
      });
      if (!result) return ctx.reply('Audio tidak berisi ucapan yang dapat dikenali.');
      return ctx.reply('*Hasil Speech-to-Text*\n' + result.slice(0, 3500));
    } catch (error) {
      if (error.code === 'MEDIA_QUEUE_FULL') return ctx.reply('Antrean media sedang penuh. Coba lagi sebentar.');
      if (error.message === 'STT_PROVIDER_DISABLED') return ctx.reply('Fitur STT menunggu GROQ_API_KEY di .env.');
      throw error;
    }
  },
};
