export class SkyVerseError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'SkyVerseError';
    this.code = options.code ?? 'SKYVERSE_ERROR';
    this.expose = options.expose ?? false;
  }
}

export function getErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function cleanDetail(value, maxLength = 180) {
  return String(value ?? '')
    .replace(/https?:\/\/\S+/gi, '[URL API]')
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi, '[kredensial disamarkan]')
    .replace(/(?:api[_-]?key|token|secret|password)=\S+/gi, '$1=[disamarkan]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function findHttpStatus(error) {
  const candidates = [
    error?.status,
    error?.statusCode,
    error?.output?.statusCode,
    error?.response?.status,
    error?.cause?.status,
    error?.cause?.response?.status,
  ];
  return candidates.map(Number).find((value) => Number.isInteger(value) && value >= 100 && value <= 599) ?? null;
}

export function formatCommandError(error) {
  const status = findHttpStatus(error);
  const provider = cleanDetail(error?.provider, 48);
  const code = cleanDetail(error?.code, 48);
  const name = cleanDetail(error?.name, 48);

  if (status) {
    const source = provider ? 'API ' + provider : 'Layanan eksternal';
    return 'Gagal menghubungi ' + source + ': HTTP ' + status
      + (code && code !== 'HTTP_ERROR' ? ' (' + code + ')' : '') + '.';
  }

  if (code === 'TIMEOUT' || name === 'TimeoutError' || name === 'AbortError') {
    return 'Permintaan ke layanan melewati batas waktu (timeout). Coba lagi beberapa saat.';
  }
  if (code === 'NETWORK_ERROR' || ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH'].includes(code)) {
    return 'Koneksi ke layanan gagal (' + (code || 'NETWORK_ERROR') + '). Periksa koneksi atau coba lagi.';
  }
  if (code === 'CIRCUIT_OPEN') {
    return 'Layanan ' + (provider || 'eksternal') + ' sedang dijeda sementara karena beberapa permintaan gagal. Coba lagi nanti.';
  }
  if (code && code !== 'SKYVERSE_ERROR') {
    return 'Command gagal: ' + code + (name ? ' [' + name + ']' : '') + '.';
  }

  const detail = cleanDetail(error?.message ?? error);
  if (detail) return 'Command gagal: ' + detail;
  return 'Command gagal karena kesalahan yang tidak diketahui.';
}
