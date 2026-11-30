import { realpathSync } from 'node:fs';
import path from 'node:path';
import { CortexError } from '../../domain/errors';
import type { Root } from '../../domain/types';

/**
 * Pure containment check using the platform's path semantics. `target` and `root` must already be
 * absolute and canonical. Windows comparisons are case-insensitive; UNC and drive letters respected.
 */
export function isPathInside(root: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const norm = (s: string): string => (platform === 'win32' ? p.normalize(s).toLowerCase() : p.normalize(s));
  const r = norm(root);
  const t = norm(target);
  if (!p.isAbsolute(r) || !p.isAbsolute(t)) return false;
  if (t === r) return true;
  const rel = p.relative(r, t);
  return rel !== '' && !rel.startsWith('..') && !p.isAbsolute(rel) && !rel.split(p.sep).includes('..');
}

/** Canonicalizes a possibly non-existent path by resolving its deepest existing ancestor. */
export function canonicalize(target: string): string {
  const abs = path.resolve(target);
  const missing: string[] = [];
  let current = abs;
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return missing.length ? path.join(real, ...missing.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return abs;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** Guards every file operation: canonical path must be inside one of the approved roots. */
export class PathGuard {
  constructor(private readonly roots: () => readonly Root[], private readonly platform: NodeJS.Platform = process.platform) {}

  /** Returns the canonical path and its root, or throws PATH_OUTSIDE_ROOT. */
  check(target: string): { path: string; root: Root } {
    if (typeof target !== 'string' || target.length === 0 || target.includes('\u0000')) throw new CortexError('PATH_OUTSIDE_ROOT', 'Invalid path');
    const canonical = canonicalize(target);
    // Longest matching root wins (nested roots).
    const matches = this.roots()
      .filter((r) => isPathInside(r.path, canonical, this.platform))
      .sort((a, b) => b.path.length - a.path.length);
    const root = matches[0];
    if (!root) throw new CortexError('PATH_OUTSIDE_ROOT', 'Path is outside the approved folders');
    return { path: canonical, root };
  }

  isAllowed(target: string): boolean {
    try {
      this.check(target);
      return true;
    } catch {
      return false;
    }
  }
}
