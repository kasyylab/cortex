import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../../src/application/logger';
import { WorkerPoolProcessor } from '../../src/adapters/workers/workerPool';
import { DEFAULT_CHUNKING } from '../../src/domain/types';
import type { IngestRequest } from '../../src/ports';
import { buildPdf } from '../../scripts/lib/minimalPdf';
import { cleanupTemps, drain, openCortex, tempDir, writeFiles } from '../helpers/env';

afterEach(cleanupTemps);

const workerEntry = new URL('../../src/main/workers/ingestWorker.ts', import.meta.url);
const tsxOptions = { execArgv: ['--import', 'tsx'] };

function request(p: string): IngestRequest {
  return { path: p, rootPath: path.dirname(p), knownHash: null, force: false, chunking: DEFAULT_CHUNKING, embedding: { provider: 'mock', baseUrl: '', model: '', apiKey: null, dimensions: null } };
}

describe('worker thread pool', () => {
  it('parses, chunks, and embeds in worker threads (Float32Array embeddings survive transfer)', async () => {
    const dir = tempDir('w-');
    writeFiles(dir, { 'a.md': '# A\n\nalpha [[B]]', 'b.pdf': buildPdf([{ paragraphs: ['page one text'] }, { paragraphs: ['page two text'] }], { title: 'B' }) });
    const pool = new WorkerPoolProcessor(workerEntry, 2, silentLogger, tsxOptions);
    try {
      const [md, pdf] = await Promise.all([pool.process(request(path.join(dir, 'a.md'))), pool.process(request(path.join(dir, 'b.pdf')))]);
      expect(md.status).toBe('indexed');
      expect(pdf.status).toBe('indexed');
      if (md.status === 'indexed' && pdf.status === 'indexed') {
        expect(md.parsed.links[0]?.target).toBe('B');
        expect(md.chunks[0]?.embedding).toBeInstanceOf(Float32Array);
        expect(md.chunks[0]?.embedding?.length).toBe(512);
        expect(pdf.chunks.map((c) => c.pageStart)).toEqual([1, 2]);
      }
      const bad = await pool.process(request(path.join(dir, 'missing.md')));
      expect(bad.status).toBe('missing');
    } finally {
      await pool.close();
    }
  });

  it('propagates typed errors from the worker', async () => {
    const dir = tempDir('w-');
    writeFiles(dir, { 'locked.pdf': buildPdf([{ paragraphs: ['x'] }], { title: 'x', userPassword: 'pw' }) });
    const pool = new WorkerPoolProcessor(workerEntry, 1, silentLogger, tsxOptions);
    try {
      await expect(pool.process(request(path.join(dir, 'locked.pdf')))).rejects.toMatchObject({ code: 'PDF_ENCRYPTED' });
    } finally {
      await pool.close();
    }
  });

  it('replaces a crashed worker and fails only the in-flight task', async () => {
    const pool = new WorkerPoolProcessor(new URL('../helpers/crashWorker.mjs', import.meta.url), 1, silentLogger);
    try {
      await expect(pool.process(request('/x/crash.md'))).rejects.toMatchObject({ code: 'INTERNAL' });
      await expect(pool.process(request('/x/fine.md'))).resolves.toEqual({ status: 'missing', path: '/x/fine.md' });
    } finally {
      await pool.close();
    }
  });

  it('follows a dynamic size: grows and shrinks with the configured concurrency (bug 3)', async () => {
    let size = 1;
    const pool = new WorkerPoolProcessor(new URL('../helpers/slowWorker.mjs', import.meta.url), () => size, silentLogger);
    const peak = async (n: number): Promise<number> => {
      let max = 0;
      const timer = setInterval(() => (max = Math.max(max, pool.activeTasks)), 5);
      await Promise.all(Array.from({ length: n }, (_, i) => pool.process(request(`/x/${i}.md`))));
      clearInterval(timer);
      return max;
    };
    try {
      expect(await peak(4)).toBe(1);
      expect(pool.workerCount).toBe(1);
      size = 3;
      expect(await peak(6)).toBe(3);
      expect(pool.workerCount).toBe(3);
      size = 1;
      expect(await peak(3)).toBe(1);
      expect(pool.workerCount).toBe(1);
    } finally {
      await pool.close();
    }
  });

  it('drives the real job queue end to end', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`n${i}.md`, `# N${i}\n\nworker note ${i} [[n${(i + 1) % 20}]]`])));
    const cortex = await openCortex({ processor: new WorkerPoolProcessor(workerEntry, 3, silentLogger, tsxOptions) });
    await cortex.roots.add(vault);
    await drain(cortex, 60_000);
    expect(cortex.store.metrics().documents).toBe(20);
    expect(cortex.store.resolvedLinks()).toHaveLength(20);
    await cortex.close();
  });
});
