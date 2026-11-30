import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupTemps, drain, openCortex, tempDir, writeFiles } from '../helpers/env';

afterEach(cleanupTemps);

const SAMPLE = path.resolve(import.meta.dirname, '../../sample_vault');

describe('in-memory document vector index', () => {
  it('serves related notes and the graph without reading embeddings from SQLite', async () => {
    const cortex = await openCortex();
    await cortex.roots.add(SAMPLE, 'sample', 'Sample');
    await drain(cortex);
    expect(cortex.docVectors.size).toBe(cortex.store.listDocs({ limit: 100 }).length);
    const loader = vi.spyOn(cortex.store, 'iterateDocVectors');
    const prepare = vi.spyOn(cortex.db.raw, 'prepare');
    const all = vi.spyOn(cortex.db, 'all');
    const get = vi.spyOn(cortex.db, 'get');
    const docs = cortex.store.listDocs({ limit: 100 });
    for (const d of docs) cortex.graph.related(d.id, 8);
    const graph = cortex.graph.graph({ includeSemantic: true });
    expect(graph.edges.some((e) => e.kind === 'semantic')).toBe(true);
    expect(loader).not.toHaveBeenCalled();
    const sql = [...prepare.mock.calls.map((c) => c[0]), ...all.mock.calls.map((c) => c[0]), ...get.mock.calls.map((c) => c[0])];
    expect(sql.filter((s) => /\bembedding\b/.test(s))).toEqual([]);
    await cortex.close();
  });

  it('stays in sync with edits, deletions, root removal, and restarts', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, {
      'cats.md': '# Cats\nCats purr, sleep in sunlight, and chase mice around the barn.',
      'kittens.md': '# Kittens\nKittens purr and chase mice; young cats sleep in sunlight.',
      'rockets.md': '# Rockets\nOrbital rockets burn liquid oxygen and kerosene during launch.',
    });
    const dataDir = tempDir('data-');
    let cortex = await openCortex({ dataDir });
    const root = await cortex.roots.add(vault);
    await drain(cortex);
    const id = (t: string): string => cortex.store.listDocs({ limit: 10 }).find((d) => d.title === t)?.id ?? '';
    expect(cortex.graph.related(id('cats'), 1)[0]?.title).toBe('kittens');

    // Edit rockets to be about cats: its vector moves immediately.
    writeFileSync(path.join(root.path, 'rockets.md'), '# Rockets\nCats purr, chase mice, and sleep in sunlight like kittens.');
    cortex.queue.enqueue('index', path.join(root.path, 'rockets.md'), root.id);
    await drain(cortex);
    expect(cortex.graph.related(id('kittens'), 2).map((r) => r.title).sort()).toEqual(['cats', 'rockets']);

    // Deleting a note removes its vector.
    const catsId = id('cats');
    rmSync(path.join(root.path, 'cats.md'));
    cortex.queue.enqueue('remove', path.join(root.path, 'cats.md'), root.id);
    await drain(cortex);
    expect(cortex.docVectors.has(catsId)).toBe(false);
    expect(cortex.graph.related(id('kittens'), 5).map((r) => r.title)).toEqual(['rockets']);

    // Restart loads the persisted vectors once.
    await cortex.close();
    cortex = await openCortex({ dataDir });
    expect(cortex.docVectors.size).toBe(2);
    await cortex.roots.remove(root.id);
    expect(cortex.docVectors.size).toBe(0);
    await cortex.close();
  });
});
