import { existsSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { serveAsset } from '../../src/main/assetResponse';
import { buildAssetUrl } from '../../src/shared/assetUrl';
import { buildPdf } from '../../scripts/lib/minimalPdf';
import { cleanupTemps, drain, openCortex, tempDir, writeFiles } from '../helpers/env';

afterEach(cleanupTemps);

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

async function vaultWith(files: Record<string, string | Uint8Array>, opts: Parameters<typeof openCortex>[0] = {}) {
  const vault = tempDir('vault-');
  writeFiles(vault, files);
  const cortex = await openCortex(opts);
  const root = await cortex.roots.add(vault);
  await drain(cortex);
  const byTitle = (t: string) => cortex.store.listDocs({ limit: 100 }).find((d) => d.title === t);
  return { cortex, root, vault: root.path, byTitle };
}

describe('Source Inspector data for multi-page PDF chunks (bug 4)', () => {
  it('returns the combined text of pageStart..pageEnd and its offset in the source', async () => {
    const { cortex, byTitle } = await vaultWith({ 'p.pdf': buildPdf([{ paragraphs: ['First page words.'] }, { paragraphs: ['Second page words.'] }, { paragraphs: ['Third page.'] }], { title: 'P' }) });
    const pdf = byTitle('P');
    const chunk = cortex.store.chunksForDoc(pdf?.id ?? '').find((c) => c.pageStart === 1);
    // A chunk spanning pages 1–2 (e.g. from a chunker that merges short pages).
    cortex.db.run('UPDATE chunks SET page_end = 2 WHERE id = ?', [chunk?.id ?? '']);
    const detail = await cortex.docs.chunk(chunk?.id ?? '');
    expect(detail.pageText).toBe('First page words.\n\nSecond page words.');
    expect(detail.pageTextStart).toBe(0);
    const rel = detail.chunk.charStart - (detail.pageTextStart ?? 0);
    expect(detail.pageText?.slice(rel, rel + detail.chunk.text.length)).toBe(detail.chunk.text);

    const third = cortex.store.chunksForDoc(pdf?.id ?? '').find((c) => c.pageStart === 3);
    const d3 = await cortex.docs.chunk(third?.id ?? '');
    expect(d3.pageText).toBe('Third page.');
    expect(d3.sourceText.slice(d3.pageTextStart ?? 0).startsWith('Third page.')).toBe(true);
    await cortex.close();
  });
});

describe('docs.list by tag (bug 5)', () => {
  it('finds notes whose tag only exists in frontmatter', async () => {
    const { cortex } = await vaultWith({ 'a.md': '---\ntags: [project-x]\n---\n# A\nno inline tag', 'b.md': '# B\n#project-x inline', 'c.md': '# C\nnothing' });
    expect(cortex.docs.list({ tag: 'project-x', limit: 10 }).map((d) => d.title).sort()).toEqual(['a', 'b']);
    expect(cortex.docs.list({ tag: '#Project-X', limit: 10 })).toHaveLength(2);
    await cortex.close();
  });
});

describe('Recycle Bin (docs.trash)', () => {
  it('trashes through the injected OS trash, inside approved folders only, and drops the index entry', async () => {
    const trashed: string[] = [];
    const { cortex, byTitle, vault } = await vaultWith({ 'keep.md': '# Keep\n[[gone]]', 'gone.md': '# Gone\nunique zebra words' }, { trashItem: (p) => Promise.resolve(void trashed.push(p)) });
    const gone = byTitle('gone');
    await cortex.docs.trash(gone?.id ?? '');
    expect(trashed).toEqual([path.join(vault, 'gone.md')]);
    expect(cortex.store.getDoc(gone?.id ?? '')).toBeNull();
    expect(cortex.store.lexicalSearch('"zebra"', {}, 5)).toEqual([]);
    expect(cortex.docVectors.has(gone?.id ?? '')).toBe(false);
    // A tampered path is refused before anything is trashed.
    const keep = byTitle('keep');
    cortex.db.run('UPDATE documents SET path = ? WHERE id = ?', ['/etc/hosts', keep?.id ?? '']);
    await expect(cortex.docs.trash(keep?.id ?? '')).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' });
    expect(trashed).toHaveLength(1);
    await cortex.close();
  });

  it('without an OS trash, moves the file into <dataDir>/Trash instead of deleting it', async () => {
    const dataDir = tempDir('data-');
    const { cortex, byTitle, vault } = await vaultWith({ 'x.md': '# X' }, { dataDir });
    await cortex.docs.trash(byTitle('x')?.id ?? '');
    expect(existsSync(path.join(vault, 'x.md'))).toBe(false);
    expect(readdirSync(path.join(dataDir, 'Trash')).some((f) => f.endsWith('-x.md'))).toBe(true);
    await cortex.close();
  });
});

describe('rename with link updates (docs.rename)', () => {
  it('renames atomically, re-indexes, and rewrites [[wikilinks]] across watched folders', async () => {
    const other = tempDir('other-');
    writeFiles(other, { 'elsewhere.md': '# Elsewhere\nAlso see [[Old Name#Part two|part 2]].' });
    const { cortex, byTitle, vault } = await vaultWith({
      'Old Name.md': '# Old\n\n## Part two\ntext',
      'a.md': '# A\nLink [[Old Name]] and `[[Old Name]]` in code.',
      'b.md': '# B\nNo links here.',
    });
    await cortex.roots.add(other);
    await drain(cortex);
    const old = byTitle('Old Name');
    const res = await cortex.docs.rename(old?.id ?? '', 'New Name', true);
    expect(res).toMatchObject({ updatedFiles: 2, updatedLinks: 2, linksSkipped: null });
    expect(res.doc.relPath).toBe('New Name.md');
    expect(existsSync(path.join(vault, 'Old Name.md'))).toBe(false);
    expect(readFileSync(path.join(vault, 'New Name.md'), 'utf8')).toContain('## Part two');
    expect(readFileSync(path.join(vault, 'a.md'), 'utf8')).toBe('# A\nLink [[New Name]] and `[[Old Name]]` in code.');
    expect(readFileSync(path.join(other, 'elsewhere.md'), 'utf8')).toContain('[[New Name#Part two|part 2]]');
    expect(cortex.store.getDoc(old?.id ?? '')).toBeNull();
    expect(cortex.graph.backlinks(res.doc.id).map((b) => b.title).sort()).toEqual(['a', 'elsewhere']);
    await cortex.close();
  });

  it('keeps the extension, refuses conflicts and empty names, and can skip link updates', async () => {
    const { cortex, byTitle, vault } = await vaultWith({ 'one.md': '# One', 'two.md': '# Two\n[[one]]', 'util.ts': 'export const x = 1;', 'c.md': 'see [[util.ts]]' });
    const one = byTitle('one');
    await expect(cortex.docs.rename(one?.id ?? '', 'two', true)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(cortex.docs.rename(one?.id ?? '', '   ', true)).rejects.toMatchObject({ code: 'VALIDATION' });
    const r = await cortex.docs.rename(one?.id ?? '', 'uno.md', false);
    expect(r.doc.relPath).toBe('uno.md');
    expect(readFileSync(path.join(vault, 'two.md'), 'utf8')).toBe('# Two\n[[one]]');
    const util = cortex.store.listDocs({ limit: 20 }).find((d) => d.relPath === 'util.ts');
    const code = await cortex.docs.rename(util?.id ?? '', 'helpers', true);
    expect(code.doc.relPath).toBe('helpers.ts');
    expect(readFileSync(path.join(vault, 'c.md'), 'utf8')).toBe('see [[helpers.ts]]');
    await cortex.close();
  });

  it('does not rewrite ambiguous links when several files share the old name', async () => {
    const { cortex, vault } = await vaultWith({ 'x/dup.md': '# Dup 1', 'y/dup.md': '# Dup 2', 'z.md': '[[dup]]' });
    const first = cortex.store.listDocs({ limit: 20 }).find((d) => d.relPath === 'x/dup.md');
    const r = await cortex.docs.rename(first?.id ?? '', 'unique', true);
    expect(r.updatedLinks).toBe(0);
    expect(r.linksSkipped).toMatch(/several files/);
    expect(readFileSync(path.join(vault, 'z.md'), 'utf8')).toBe('[[dup]]');
    await cortex.close();
  });
});

describe('local images (cortex-asset:// protocol)', () => {
  it('serves images relative to the note and blocks traversal, symlink escapes, and non-images', async () => {
    const outside = tempDir('outside-');
    writeFiles(outside, { 'secret.png': PNG });
    const { cortex, byTitle, vault } = await vaultWith({ 'notes/n.md': '# N\n![a](img/a.png)', 'notes/img/a.png': PNG, 'root.png': PNG, 'notes/data.md': '# data' });
    symlinkSync(path.join(outside, 'secret.png'), path.join(vault, 'notes', 'link.png'));
    const id = byTitle('n')?.id ?? '';
    const ok = await serveAsset(cortex.docs, buildAssetUrl(id, 'img/a.png'));
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(Buffer.from(ok.body ?? new Uint8Array()).equals(PNG)).toBe(true);
    expect((await serveAsset(cortex.docs, buildAssetUrl(id, './img/a%20b.png'))).status).toBe(404);
    // Root-relative fallback (e.g. Obsidian-style references from the vault root).
    expect((await serveAsset(cortex.docs, buildAssetUrl(id, 'root.png'))).status).toBe(200);
    expect((await serveAsset(cortex.docs, buildAssetUrl(id, `../${path.relative(vault, outside)}/secret.png`))).status).toBe(403);
    expect((await serveAsset(cortex.docs, buildAssetUrl(id, path.join(outside, 'secret.png')))).status).toBe(403);
    expect((await serveAsset(cortex.docs, buildAssetUrl(id, 'link.png'))).status).toBe(403);
    expect((await serveAsset(cortex.docs, buildAssetUrl(id, 'data.md'))).status).toBe(400);
    expect((await serveAsset(cortex.docs, buildAssetUrl(id, 'https://evil.example/x.png'))).status).toBe(400);
    expect((await serveAsset(cortex.docs, buildAssetUrl('unknown-doc', 'img/a.png'))).status).toBe(404);
    expect((await serveAsset(cortex.docs, 'cortex-asset://bogus')).status).toBe(400);
    await cortex.close();
  });
});
