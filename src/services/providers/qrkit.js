import { createProviderHttpClient } from './http.js';

const DEFAULT_BASE_URL = 'https://qrkit.tools/api/qr';
const MAX_QR_RESPONSE_BYTES = 3 * 1024 * 1024;

export function createQrProvider({
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl = globalThis.fetch,
} = {}) {
  const client = createProviderHttpClient({
    fetchImpl,
    timeoutMs: 15_000,
    maxResponseBytes: MAX_QR_RESPONSE_BYTES,
    retries: 1,
    failureThreshold: 3,
    cooldownMs: 15_000,
  });

  return Object.freeze({
    async generate(data, { size = 512, format = 'png', ecc = 'H' } = {}) {
      const value = String(data ?? '').trim();
      if (!value) throw new Error('Teks atau URL QR tidak boleh kosong.');
      if (value.length > 2048) throw new Error('Isi QR terlalu panjang (maksimum 2048 karakter).');
      const url = new URL(baseUrl);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('URL QR provider harus menggunakan HTTP(S).');
      url.searchParams.set('data', value);
      url.searchParams.set('size', String(Math.max(64, Math.min(1024, Number(size) || 512))));
      const outputFormat = format === 'svg' ? 'svg' : 'png';
      url.searchParams.set('format', outputFormat);
      url.searchParams.set('ecc', ['L', 'M', 'Q', 'H'].includes(String(ecc).toUpperCase()) ? String(ecc).toUpperCase() : 'H');

      const response = await client.requestBuffer('qrkit', url, {
        timeoutMs: 15_000,
        maxBytes: MAX_QR_RESPONSE_BYTES,
        expectedContentType: 'image/',
        headers: { accept: outputFormat === 'svg' ? 'image/svg+xml' : 'image/png' },
      });
      if (!Buffer.isBuffer(response.data) || response.data.length === 0) {
        throw new Error('QR provider mengembalikan gambar kosong.');
      }
      return response.data;
    },
  });
}
