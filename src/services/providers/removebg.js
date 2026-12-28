import { createProviderHttpClient } from './http.js';

export function createRemoveBgProvider({
  baseUrl = 'https://clearbackdrop.com/api/v1',
  fetchImpl = globalThis.fetch,
} = {}) {
  const client = createProviderHttpClient({
    fetchImpl,
    timeoutMs: 45_000,
    maxResponseBytes: 20 * 1024 * 1024,
    retries: 2,
    failureThreshold: 3,
    cooldownMs: 30_000,
  });

  return Object.freeze({
    getStatus: client.getStatus,
    resetProvider: client.resetProvider,
    resetAll: client.resetAll,
    async remove(buffer, { filename = 'image.jpg', mimeType = 'image/jpeg' } = {}) {
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new Error('Input gambar kosong.');
      }
      if (buffer.length > 20 * 1024 * 1024) {
        throw new Error('Input gambar terlalu besar untuk diproses.');
      }

      const form = new FormData();
      form.append('image', new Blob([buffer], { type: mimeType }), filename);

      const response = await client.requestBuffer(
        'clearbackdrop-removebg',
        `${baseUrl.replace(/\/$/, '')}/remove-background`,
        {
          method: 'POST',
          body: form,
          timeoutMs: 45_000,
          maxBytes: 20 * 1024 * 1024,
          expectedContentType: 'image/',
        },
      );

      const output = response.data;
      if (!Buffer.isBuffer(output) || output.length === 0) {
        throw new Error('ClearBackdrop mengembalikan file kosong.');
      }
      return output;
    },
  });
}
