const SECRET_PATTERNS = [
  [/https?:\\/\\/[^\\s]+/gi, '[URL disamarkan]'],
  [/\\b(?:Bearer|Basic)\\s+[^\\s]+/gi, '[kredensial disamarkan]'],
  [/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization)=)[^&\\s]+/gi, '$1[disamarkan]'],
  [/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization)\\s*[:=]\\s*)[^,;\\s]+/gi, '$1[disamarkan]'],
];

export function redactErrorText(value, maxLength = 240) {
  let text = String(value ?? '');
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement);
  return text.replace(/[\\r\\n\\t]+/g, ' ').replace(/\\s{2,}/g, ' ').trim().slice(0, maxLength);
}

export function reportError(logger, error, { context = 'application', level = 'error', details = {} } = {}) {
  const message = redactErrorText(error instanceof Error ? error.message : error);
  const name = redactErrorText(error?.name ?? 'Error', 48);
  const code = redactErrorText(error?.code ?? error?.statusCode ?? error?.status ?? '', 48);
  const safeDetails = {};
  for (const [key, value] of Object.entries(details ?? {})) {
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      safeDetails[key] = typeof value === 'string' ? redactErrorText(value, 100) : value;
    }
  }
  const payload = { context: redactErrorText(context, 64), name, ...(code ? { code } : {}), ...(message ? { message } : {}), ...safeDetails };
  const write = typeof logger?.[level] === 'function' ? logger[level].bind(logger) : logger?.error?.bind(logger);
  if (write) write('SkyVerse error', payload);
  return payload;
}
