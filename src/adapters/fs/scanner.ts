import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/** Directory names never descended into. */
export const IGNORED_DIRS: ReadonlySet<string> = new Set(['node_modules', '.git', '.hg', '.svn', '.obsidian', '.trash', '.cortex', '__pycache__', '.venv', 'venv', 'target', 'dist', 'build', '.next', '.idea', '.vscode']);

export function isIgnoredName(name: string): boolean {
  return name.startsWith('.') || name.startsWith('~$') || IGNORED_DIRS.has(name);
}

/** True if any path segment below `root` is ignored. */
export function isIgnoredPath(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (rel === '' || rel.startsWith('..')) return false;
  return rel.split(path.sep).some(isIgnoredName);
}

export interface ScannedFile {
  path: string;
  size: number;
  mtimeMs: number;
}

/** Recursively lists supported files under a root (symlinks are not followed). */
export async function scanFiles(root: string, supports: (ext: string) => boolean, maxFiles = 200_000): Promise<ScannedFile[]> {
  const out: ScannedFile[] = [];
  const stack = [root];
  while (stack.length > 0 && out.length < maxFiles) {
    const dir = stack.pop() as string;
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (isIgnoredName(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile() && supports(path.extname(e.name).toLowerCase())) {
        try {
          const st = await stat(full);
          out.push({ path: full, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
        } catch {
          // vanished during scan
        }
      }
    }
  }
  return out;
}
