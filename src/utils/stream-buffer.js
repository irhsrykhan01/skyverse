export async function streamToBuffer(stream, maxBytes, label = 'Media', { timeoutMs = 30_000 } = {}) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    throw new TypeError(label + ' tidak menghasilkan stream yang dapat dibaca.');
  }

  const byteLimit = Math.max(1, Number(maxBytes) || 1);
  const timeout = Math.max(1, Number(timeoutMs) || 30_000);
  let timeoutError = null;
  const timer = setTimeout(() => {
    timeoutError = new Error(label + ' melewati batas waktu ' + Math.ceil(timeout / 1000) + ' detik.');
    timeoutError.code = 'STREAM_TIMEOUT';
    if (typeof stream.destroy === 'function') {
      stream.destroy(timeoutError);
    } else if (typeof stream.cancel === 'function') {
      void stream.cancel(timeoutError).catch(() => {});
    }
  }, timeout);

  try {
    const chunks = [];
    let total = 0;
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > byteLimit) {
        if (typeof stream.destroy === 'function') stream.destroy();
        throw new Error(label + ' melebihi batas ukuran.');
      }
      chunks.push(buffer);
    }
    if (timeoutError) throw timeoutError;
    return Buffer.concat(chunks, total);
  } finally {
    clearTimeout(timer);
  }
}
