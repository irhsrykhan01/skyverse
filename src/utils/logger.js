const levels = Object.freeze({ debug: 10, info: 20, success: 25, warn: 30, error: 40 });
const TAGS = Object.freeze({
  debug: { label: 'debug', color: '\x1b[90m' },
  info: { label: 'info', color: '\x1b[94m' },
  success: { label: 'success', color: '\x1b[92;1m' },
  warn: { label: 'warn', color: '\x1b[93;1m' },
  error: { label: 'error', color: '\x1b[91;1m' },
});
const RESET = '\x1b[0m';
const DIM = '\x1b[90;1m';
const useColor = process.env.NO_COLOR === undefined && process.env.FORCE_COLOR !== '0' && process.env.TERM !== 'dumb';

function paint(value, code) { return useColor ? code + value + RESET : value; }
function timestamp() {
  const now = new Date();
  return [now.getHours(), now.getMinutes(), now.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':');
}
function formatMeta(meta) {
  return Object.entries(meta)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(' | ');
}
function write(level, message, meta = undefined) {
  const tag = TAGS[level] ?? { label: level, color: '\x1b[96m' };
  const prefix = paint(`[${timestamp()}]`, DIM) + ' ' + paint(`[${tag.label}]`, tag.color);
  const suffix = meta && Object.keys(meta).length ? ` ${paint(formatMeta(meta), DIM)}` : '';
  const line = `${prefix} ${String(message)}${suffix}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else if (level !== 'debug') console.log(line);
}
export function createLogger(level = 'info') {
  const threshold = levels[level] ?? levels.info;
  return Object.freeze({
    debug: (message, meta) => levels.debug >= threshold && write('debug', message, meta),
    info: (message, meta) => levels.info >= threshold && write('info', message, meta),
    success: (message, meta) => levels.success >= threshold && write('success', message, meta),
    warn: (message, meta) => levels.warn >= threshold && write('warn', message, meta),
    error: (message, meta) => levels.error >= threshold && write('error', message, meta),
  });
}
