import { isAbsolute, relative, resolve, sep } from 'node:path';
import { useMultiFileAuthState } from '@whiskeysockets/baileys';

export function resolveSafeAuthPath(authPath, cwd = process.cwd()) {
  const root = resolve(cwd);
  const sessionRoot = resolve(root, 'sessions');
  const target = resolve(root, String(authPath ?? ''));
  const relativePath = relative(sessionRoot, target);
  if (!relativePath || relativePath === '.' || relativePath === '..'
    || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error('AUTH_PATH harus menunjuk ke subdirektori khusus di dalam ./sessions; penghapusan sesi dibatalkan demi keamanan.');
  }
  return target;
}

export async function loadAuthState(authPath) {
  return useMultiFileAuthState(authPath);
}
