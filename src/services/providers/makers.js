const DEFAULT_BRAT_BASE_URL = 'https://aqul-brat.hf.space';
const DEFAULT_NEXRAY_BASE_URL = 'https://api.nexray.web.id';
import { createProviderHttpClient } from './http.js';

const DEFAULT_BRAT_BASE_URL = 'https://aqul-brat.hf.space';
const DEFAULT_NEXRAY_BASE_URL = 'https://api.nexray.web.id';
const MAX_BRAT_TEXT_LENGTH = 250;
const MAX_BRATVID_FRAMES = 24;

async function requestMedia(client, provider, url, { maxBytes = 12 * 1024 * 1024 } = {}) {
  const response = await client.request(provider, url, {
    responseType: 'auto',
    timeoutMs: 30_000,
    maxBytes,
    headers: { accept: 'image/*, application/json, */*' },
  });

  if (Buffer.isBuffer(response.data)) {
    if (!response.data.length) throw new Error('Maker mengembalikan media kosong.');
    return { media: response.data, mimeType: response.contentType.split(';', 1)[0] };
  }

  const body = response.data;
  if (body && typeof body === 'object' && body.status === false) {
    throw new Error(String(body.error?.message ?? body.error ?? body.message ?? 'Maker menolak request.'));
  }
  return body;
}

function validateBratText(text) {
  const value = String(text).trim();
  if (!value) throw new Error('Teks Brat tidak boleh kosong.');
  if (value.length > MAX_BRAT_TEXT_LENGTH) throw new Error(`Teks Brat maksimal ${MAX_BRAT_TEXT_LENGTH} karakter.`);
  return value;
}

function progressivePhrases(text) {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const limited = words.slice(0, MAX_BRATVID_FRAMES);
  if (limited.length === 1) return [limited[0], limited[0]];
  return limited.map((_, index) => limited.slice(0, index + 1).join(' '));
}

export function createMakerProvider({
  bratBaseUrl = DEFAULT_BRAT_BASE_URL,
  nexrayBaseUrl = DEFAULT_NEXRAY_BASE_URL,
  fetchImpl = globalThis.fetch,
} = {}) {
  const client = createProviderHttpClient({ fetchImpl, retries: 2, failureThreshold: 3, cooldownMs: 20_000 });
  const brat = (text) => {
    const value = validateBratText(text);
    return requestMedia(client, 'brat-maker', `${baseUrl(bratBaseUrl)}/?text=${encodeURIComponent(value)}`);
  };

  const bratFrames = async (text) => {
    const value = validateBratText(text);
    const phrases = progressivePhrases(value);
    const frames = [];
    for (const phrase of phrases) {
      const result = await brat(phrase);
      if (!result?.media || !Buffer.isBuffer(result.media)) {
        throw new Error('Brat API tidak mengembalikan gambar yang valid.');
      }
      frames.push(result.media);
    }
    return frames;
  };

  const iqc = (text) => {
    const value = String(text).trim();
    if (!value) throw new Error('Teks IQC tidak boleh kosong.');
    return requestMedia(client, 'nexray-iqc', `${baseUrl(nexrayBaseUrl)}/maker/iqc?text=${encodeURIComponent(value)}`);
  };

  return Object.freeze({ brat, bratFrames, iqc });
}
