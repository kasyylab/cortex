import { createHash, randomUUID } from 'node:crypto';

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Paths are compared case-insensitively on Windows (and macOS default volumes behave the same). */
export function pathKey(path: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path;
}

export function docIdForPath(canonicalPath: string, platform: NodeJS.Platform = process.platform): string {
  return sha256Hex(`doc:${pathKey(canonicalPath, platform)}`).slice(0, 24);
}

export function rootIdForPath(canonicalPath: string, platform: NodeJS.Platform = process.platform): string {
  return sha256Hex(`root:${pathKey(canonicalPath, platform)}`).slice(0, 16);
}

export function newId(): string {
  return randomUUID();
}
