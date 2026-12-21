export function withTimeout(promise, timeoutMs, {
  message = 'Operasi melewati batas waktu.',
  code = 'OPERATION_TIMEOUT',
} = {}) {
  const duration = Number(timeoutMs);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new TypeError('timeoutMs harus berupa angka positif.');
  }

  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(message);
      error.code = code;
      reject(error);
    }, duration);
  });

  // This bounds how long the caller waits. It cannot cancel an underlying
  // operation unless that operation exposes its own cancellation mechanism.
  return Promise.race([Promise.resolve(promise), timeoutPromise])
    .finally(() => clearTimeout(timer));
}
