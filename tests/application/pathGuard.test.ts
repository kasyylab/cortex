import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PathGuard, canonicalize, isPathInside } from '../../src/application/security/pathGuard';
import type { Root } from '../../src/domain/types';
import { cleanupTemps, tempDir } from '../helpers/env';

afterEach(cleanupTemps);

describe('isPathInside', () => {
  it.each([
    ['/vault', '/vault/a.md', true],
    ['/vault', '/vault', true],
    ['/vault', '/vault/../etc/passwd', false],
    ['/vault', '/vault2/a.md', false],
    ['/vault', '/vaul', false],
    ['/vault', '/vault/sub/../../x', false],
    ['/vault', 'relative/a.md', false],
    ['/vault/', '/vault/x', true],
  ])('posix %s ⊇ %s = %s', (root, target, expected) => {
    expect(isPathInside(root, target, 'linux')).toBe(expected);
  });

  it.each([
    ['C:\\Users\\Ana\\Vault', 'c:\\users\\ana\\vault\\Notes\\a.md', true],
    ['C:\\Users\\Ana\\Vault', 'C:\\Users\\Ana\\Vault2\\a.md', false],
    ['C:\\Users\\Ana\\Vault', 'C:\\Users\\Ana\\Vault\\..\\Secrets\\k.txt', false],
    ['C:\\Users\\Ana\\Vault', 'D:\\Users\\Ana\\Vault\\a.md', false],
    ['C:\\Users\\Ana\\Vault', 'C:/Users/Ana/Vault/a.md', true],
    ['\\\\server\\share\\vault', '\\\\server\\share\\vault\\a.md', true],
    ['\\\\server\\share\\vault', '\\\\server\\other\\vault\\a.md', false],
  ])('win32 %s ⊇ %s = %s', (root, target, expected) => {
    expect(isPathInside(root, target, 'win32')).toBe(expected);
  });
});

describe('PathGuard', () => {
  function setup(): { guard: PathGuard; vault: string; outside: string } {
    const base = tempDir('guard-');
    const vault = canonicalize(path.join(base, 'vault'));
    const outside = canonicalize(path.join(base, 'outside'));
    mkdirSync(path.join(vault, 'notes'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(vault, 'notes', 'a.md'), '# a');
    writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    symlinkSync(path.join(outside, 'secret.txt'), path.join(vault, 'link-to-secret.txt'));
    symlinkSync(outside, path.join(vault, 'linked-dir'));
    const roots: Root[] = [{ id: 'r', path: vault, label: 'vault', kind: 'user', addedAt: 0 }];
    return { guard: new PathGuard(() => roots, process.platform), vault, outside };
  }

  it('allows files inside roots, including not-yet-existing files', () => {
    const { guard, vault } = setup();
    expect(guard.check(path.join(vault, 'notes', 'a.md')).path).toBe(path.join(vault, 'notes', 'a.md'));
    expect(guard.check(path.join(vault, 'notes', 'new', 'b.md')).root.id).toBe('r');
  });

  it.each([
    (v: string) => path.join(v, '..', 'outside', 'secret.txt'),
    (v: string) => `${v}/notes/../../outside/secret.txt`,
    (v: string) => path.join(v, 'link-to-secret.txt'),
    (v: string) => path.join(v, 'linked-dir', 'secret.txt'),
    (v: string) => path.join(v, 'linked-dir', 'new-file.md'),
    () => '/etc/passwd',
    (v: string) => `${v}\u0000.md`,
    () => '',
  ])('rejects traversal and symlink escapes (#%#)', (make) => {
    const { guard, vault } = setup();
    expect(() => guard.check(make(vault))).toThrow(expect.objectContaining({ code: 'PATH_OUTSIDE_ROOT' }) as Error);
  });
});
