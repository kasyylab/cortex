import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../src/adapters/sqlite/database';
import { silentLogger } from '../../src/application/logger';
import { WorkerPoolProcessor } from '../../src/adapters/workers/workerPool';
import { cleanupTemps, drain, openCortex, tempDir, writeFiles } from '../helpers/env';

afterEach(cleanupTemps);

const TOPICS = ['memory', 'focus', 'retrieval', 'architecture', 'travel', 'cooking', 'statistics', 'gardening'];

function note(i: number, version = 0): string {
  const topic = TOPICS[i % TOPICS.length] ?? 'misc';
  return `---\ntags: [${topic}]\n---\n# Note ${i}\n\nThis note v${version} discusses ${topic} and links to [[note-${(i + 7) % 300}]].\n\n## Details\n\n${`Paragraph about ${topic} number ${i}. `.repeat(12)}\n`;
}

describe('parallel ingestion with concurrent search', () => {
  it('stays consistent with no lock errors while indexing, editing, and searching at the same time', async () => {
    const vault = tempDir('stress-');
    writeFiles(vault, Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`batch${i % 10}/note-${i}.md`, note(i)])));
    const dataDir = tempDir('data-');
    const cortex = await openCortex({
      dataDir,
      processor: new WorkerPoolProcessor(new URL('../../src/main/workers/ingestWorker.ts', import.meta.url), 4, silentLogger, { execArgv: ['--import', 'tsx'] }),
    });
    await cortex.settings.update({ queue: { concurrency: 4 } });

    // A second, independent connection (as another thread/process would have) reads continuously.
    const reader = new Database(path.join(dataDir, 'cortex.db'), { readOnly: true });
    const errors: unknown[] = [];
    let searches = 0;
    let readerQueries = 0;
    let indexing = true;

    const root = await cortex.roots.add(vault);
    const searchLoop = (async () => {
      while (indexing) {
        try {
          const topic = TOPICS[searches % TOPICS.length] ?? 'memory';
          const res = await cortex.search.search({ query: `${topic} paragraph`, mode: searches % 3 === 0 ? 'lexical' : 'hybrid', filters: searches % 2 ? { tags: [topic] } : {}, limit: 10 });
          for (const r of res.results) if (!cortex.store.getChunk(r.chunkId)) throw new Error(`dangling result ${r.chunkId}`);
          searches++;
        } catch (err) {
          errors.push(err);
        }
        await new Promise((r) => setImmediate(r));
      }
    })();
    const readerLoop = (async () => {
      while (indexing) {
        try {
          reader.all("SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH '\"paragraph\"' LIMIT 20");
          reader.get('SELECT COUNT(*) AS n FROM chunks');
          readerQueries++;
        } catch (err) {
          errors.push(err);
        }
        await new Promise((r) => setTimeout(r, 2));
      }
    })();

    // Edit a third of the files while the first pass is still running.
    await new Promise((r) => setTimeout(r, 150));
    for (let i = 0; i < 300; i += 3) {
      writeFileSync(path.join(root.path, `batch${i % 10}`, `note-${i}.md`), note(i, 1));
      cortex.queue.enqueue('index', path.join(root.path, `batch${i % 10}`, `note-${i}.md`), root.id);
    }
    await drain(cortex, 120_000);
    indexing = false;
    await Promise.all([searchLoop, readerLoop]);


    expect(errors).toEqual([]);
    expect(searches).toBeGreaterThan(5);
    expect(readerQueries).toBeGreaterThan(5);
    const m = cortex.store.metrics();
    expect(m.documents).toBe(300);
    expect(cortex.jobs.counts().failed).toBe(0);
    expect(cortex.db.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check).toBe('ok');
    expect(cortex.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM chunks_fts')?.n).toBe(m.chunks);
    expect(cortex.vectors.size).toBe(m.vectors);
    // Every edited file reflects its final version.
    const v1 = await cortex.search.search({ query: '"v1 discusses"', mode: 'lexical', filters: {}, limit: 100 });
    expect(new Set(v1.results.map((r) => r.docId)).size).toBe(100);
    expect(cortex.store.resolvedLinks().length).toBe(300);
    reader.close();
    await cortex.close();
  }, 180_000);
});
