import { lstatSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { useMultiFileAuthState } from '@whiskeysockets/baileys';

function rejectSymlinkComponents(sessionRoot, target, operation) {
  const components = [sessionRoot];
  let current = sessionRoot;
  for (const part of relative(sessionRoot, target).split(sep).filter(Boolean)) {
    current = resolve(current, part);
    components.push(current);
  }

  for (const component of components) {
    let metadata;
    try {
      metadata = lstatSync(component);
    } catch (error) {
      if (error?.code === 'ENOENT') break;
      throw error;
    }
    if (metadata.isSymbolicLink()) {
      throw new Error('AUTH_PATH tidak boleh melewati symbolic link; ' + operation + ' ditolak demi keamanan.');
    }
  }
}

export function resolveSafeAuthPath(authPath, cwd = process.cwd(), operation = 'auth access') {
  const root = resolve(cwd);
  const sessionRoot = resolve(root, 'sessions');
  const target = resolve(root, String(authPath ?? ''));
  const relativePath = relative(sessionRoot, target);
  if (!relativePath || relativePath === '.' || relativePath === '..'
    || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error('AUTH_PATH harus menunjuk ke subdirektori khusus di dalam ./sessions; ' + operation + ' ditolak demi keamanan.');
  }
  rejectSymlinkComponents(sessionRoot, target, operation);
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
