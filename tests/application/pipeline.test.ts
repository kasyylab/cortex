import { rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildFtsQuery } from '../../src/domain/search/ftsQuery';
import { buildPdf } from '../../scripts/lib/minimalPdf';
import { cleanupTemps, drain, openCortex, tempDir, writeFiles } from '../helpers/env';

afterEach(cleanupTemps);

const NOTES = {
  'Spaced Repetition.md': '---\ntags: [learning]\naliases: [SRS]\n---\n# Spaced Repetition\nReview at growing intervals. Related: [[Forgetting Curve]].\n',
  'Forgetting Curve.md': '# Forgetting Curve\nEbbinghaus measured memory decay. See [[SRS]] and #memory.\n',
  'code/util.ts': 'export function add(a: number, b: number) {\n  return a + b;\n}\n',
  'papers/primer.pdf': buildPdf([{ paragraphs: ['Hybrid retrieval primer page one.'] }, { paragraphs: ['Reciprocal rank fusion on page two.'] }], { title: 'Primer' }),
  'ignored/.hidden.md': '# hidden',
  'node_modules/pkg/readme.md': '# vendored',
  'image.png': 'not indexed',
};

describe('incremental ingestion pipeline', () => {
  it('indexes supported files with chunks, FTS rows, vectors, tags, aliases, and links', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, NOTES);
    const cortex = await openCortex();
    const root = await cortex.roots.add(vault);
    await drain(cortex);

    const docs = cortex.store.listDocs({ rootId: root.id, limit: 100 });
    expect(docs.map((d) => d.relPath).sort()).toEqual(['Forgetting Curve.md', 'Spaced Repetition.md', 'code/util.ts', 'papers/primer.pdf']);
    const m = cortex.store.metrics();
    expect(m.chunks).toBeGreaterThanOrEqual(5);
    expect(m.vectors).toBe(m.chunks);
    expect(cortex.vectors.size).toBe(m.chunks);
    expect(cortex.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM chunks_fts')?.n).toBe(m.chunks);

    const srs = docs.find((d) => d.title === 'Spaced Repetition');
    expect(srs?.tags).toEqual(['learning']);
    const backlinks = cortex.store.backlinks(srs?.id ?? '');
    expect(backlinks.map((b) => b.title)).toEqual(['Forgetting Curve']); // resolved via alias "SRS"
    const pdfHit = cortex.store.lexicalSearch(buildFtsQuery('reciprocal fusion') ?? '', {}, 5)[0];
    expect(cortex.store.getChunk(pdfHit?.chunkId ?? '')?.pageStart).toBe(2);
    await cortex.close();
  });

  it('skips unchanged files, re-indexes modified files, and prunes deleted ones', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, NOTES);
    const dataDir = tempDir('data-');
    let cortex = await openCortex({ dataDir });
    const root = await cortex.roots.add(vault);
    await drain(cortex);
    const before = cortex.store.getDocByPath(path.join(cortex.store.getRoot(root.id)?.path ?? '', 'Forgetting Curve.md'));
    expect(before).not.toBeNull();

    // Touch without changing content: reconciliation queues it, hash says unchanged.
    const fcPath = before?.path ?? '';
    const future = new Date(Date.now() + 60_000);
    utimesSync(fcPath, future, future);
    await cortex.roots.reconcile(root);
    await drain(cortex);
    expect(cortex.store.getDocByPath(fcPath)?.indexedAt).toBe(before?.indexedAt);

    // Modify: chunks replaced, old chunk ids gone, links updated.
    writeFileSync(fcPath, '# Forgetting Curve\nUpdated text about retention without links.\n');
    await cortex.roots.reconcile(root);
    await drain(cortex);
    const srsId = cortex.store.listDocs({ limit: 10, query: 'Spaced' })[0]?.id ?? '';
    expect(cortex.store.backlinks(srsId)).toEqual([]);
    expect(cortex.store.lexicalSearch(buildFtsQuery('ebbinghaus') ?? '', {}, 5)).toEqual([]);
    expect(cortex.store.lexicalSearch(buildFtsQuery('retention') ?? '', {}, 5)).toHaveLength(1);

    // Delete while closed: reconciliation on next start prunes everything derived from it.
    await cortex.close();
    rmSync(fcPath);
    rmSync(path.join(vault, 'code'), { recursive: true });
    cortex = await openCortex({ dataDir });
    await drain(cortex);
    expect(cortex.store.getDocByPath(fcPath)).toBeNull();
    expect(cortex.store.listDocs({ limit: 100 }).map((d) => d.relPath).sort()).toEqual(['Spaced Repetition.md', 'papers/primer.pdf']);
    const orphanChunks = cortex.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM chunks c LEFT JOIN documents d ON d.id = c.doc_id WHERE d.id IS NULL')?.n;
    expect(orphanChunks).toBe(0);
    expect(cortex.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM chunks_fts')?.n).toBe(cortex.store.metrics().chunks);
    expect(cortex.vectors.size).toBe(cortex.store.metrics().chunks);
    await cortex.close();
  });

  it('records permanent parse failures without blocking other files', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, {
      'good.md': '# Good\ntext',
      'locked.pdf': buildPdf([{ paragraphs: ['secret'] }], { title: 'x', userPassword: 'pw' }),
      'scan.pdf': buildPdf([{ paragraphs: [] }], { title: 'scan' }),
    });
    const cortex = await openCortex();
    await cortex.roots.add(vault);
    await drain(cortex);
    const failed = cortex.jobs.list('failed', 10);
    expect(failed.map((j) => path.basename(j.path)).sort()).toEqual(['locked.pdf', 'scan.pdf']);
    expect(failed.find((j) => j.path.endsWith('locked.pdf'))?.lastError).toMatch(/password-protected/);
    expect(failed.every((j) => j.attempts === 1)).toBe(true); // permanent errors are not retried
    expect(cortex.store.listDocs({ limit: 10 }).map((d) => d.title)).toEqual(['good']);
    await cortex.close();
  });

  it('removing a root removes all of its data', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, NOTES);
    const cortex = await openCortex();
    const root = await cortex.roots.add(vault);
    await drain(cortex);
    await cortex.roots.remove(root.id);
    expect(cortex.store.listDocs({ rootId: root.id, limit: 10 })).toEqual([]);
    expect(cortex.store.metrics().chunks).toBe(0);
    expect(cortex.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM chunks_fts')?.n).toBe(0);
    expect(cortex.vectors.size).toBe(0);
    await cortex.close();
  });

  it('rejects overlapping roots', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'sub/a.md': '# a' });
    const cortex = await openCortex();
    await cortex.roots.add(vault);
    await expect(cortex.roots.add(path.join(vault, 'sub'))).rejects.toMatchObject({ code: 'CONFLICT' });
    await cortex.close();
  });
});
