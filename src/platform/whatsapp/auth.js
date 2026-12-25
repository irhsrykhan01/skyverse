import { isAbsolute, relative, resolve, sep } from 'node:path';
import { useMultiFileAuthState } from '@whiskeysockets/baileys';

export function resolveSafeAuthPath(authPath, cwd = process.cwd(), operation = 'auth access') {
  const root = resolve(cwd);
  const sessionRoot = resolve(root, 'sessions');
  const target = resolve(root, String(authPath ?? ''));
  const relativePath = relative(sessionRoot, target);
  if (!relativePath || relativePath === '.' || relativePath === '..'
    || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error('AUTH_PATH harus menunjuk ke subdirektori khusus di dalam ./sessions; ' + operation + ' ditolak demi keamanan.');
  }
  return target;
}

export function formatSafeAuthPath(authPath, cwd = process.cwd()) {
  const safePath = resolveSafeAuthPath(authPath, cwd);
  const relativePath = relative(resolve(cwd), safePath).split(sep).join('/');
  return `./${relativePath}`;
}

export async function loadAuthState(authPath) {
  return useMultiFileAuthState(authPath);
}
