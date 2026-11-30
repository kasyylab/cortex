import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { InlineIngestProcessor } from '../../src/application/ingest/processors';
import { backoffDelay } from '../../src/application/ingest/jobQueue';
import { CortexError } from '../../src/domain/errors';
import type { IngestProcessor, IngestRequest, IngestResult } from '../../src/ports';
import { cleanupTemps, drain, openCortex, tempDir, waitFor, writeFiles } from '../helpers/env';

afterEach(cleanupTemps);

/** Wraps the real pipeline and injects failures / delays per file name. */
class ScriptedProcessor implements IngestProcessor {
  readonly calls: string[] = [];
  failures = new Map<string, number>();
  delayMs = 0;
  active = 0;
  maxActive = 0;
  private readonly inner = new InlineIngestProcessor();

  async process(request: IngestRequest): Promise<IngestResult> {
    const name = path.basename(request.path);
    this.calls.push(name);
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      const left = this.failures.get(name) ?? 0;
      if (left > 0) {
        this.failures.set(name, left - 1);
        throw new CortexError('PROVIDER_ERROR', `transient failure for ${name}`);
      }
      return await this.inner.process(request);
    } finally {
      this.active--;
    }
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

describe('persistent job queue', () => {
  it('computes capped exponential backoff', () => {
    const cfg = { backoffBaseMs: 100, backoffMaxMs: 1000 };
    expect([1, 2, 3, 4, 5, 6].map((a) => backoffDelay(a, cfg))).toEqual([100, 200, 400, 800, 1000, 1000]);
  });

  it('retries transient failures with backoff and eventually succeeds', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'flaky.md': '# Flaky\ncontent', 'ok.md': '# Ok' });
    const processor = new ScriptedProcessor();
    processor.failures.set('flaky.md', 2);
    const cortex = await openCortex({ processor });
    await cortex.roots.add(vault);
    await drain(cortex);
    expect(processor.calls.filter((c) => c === 'flaky.md')).toHaveLength(3);
    expect(cortex.store.listDocs({ limit: 10 }).map((d) => d.title).sort()).toEqual(['flaky', 'ok']);
    expect(cortex.jobs.counts().failed).toBe(0);
    await cortex.close();
  });

  it('marks a job failed after maxAttempts and supports manual retry', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'down.md': '# Down' });
    const processor = new ScriptedProcessor();
    processor.failures.set('down.md', 10);
    const cortex = await openCortex({ processor });
    await cortex.settings.update({ queue: { maxAttempts: 3 } });
    await cortex.roots.add(vault);
    await drain(cortex);
    const [failed] = cortex.jobs.list('failed', 5);
    expect(failed?.attempts).toBe(3);
    expect(failed?.lastError).toContain('transient failure');
    processor.failures.set('down.md', 0);
    expect(cortex.queue.retryFailed(failed?.id)).toBe(1);
    await drain(cortex);
    expect(cortex.jobs.counts().failed).toBe(0);
    expect(cortex.store.listDocs({ limit: 5 })[0]?.title).toBe('down');
    await cortex.close();
  });

  it('honours bounded concurrency and pause/resume', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`n${i}.md`, `# Note ${i}\nbody ${i}`])));
    const processor = new ScriptedProcessor();
    processor.delayMs = 15;
    const cortex = await openCortex({ processor });
    await cortex.settings.update({ queue: { concurrency: 3 } });
    cortex.queue.pause();
    await cortex.roots.add(vault);
    await new Promise((r) => setTimeout(r, 60));
    expect(processor.calls).toHaveLength(0);
    expect(cortex.jobs.counts().pending).toBe(12);
    cortex.queue.resume();
    await drain(cortex);
    expect(processor.maxActive).toBeLessThanOrEqual(3);
    expect(processor.maxActive).toBeGreaterThan(1);
    expect(cortex.store.metrics().documents).toBe(12);
    await cortex.close();
  });

  it('serializes jobs per path and coalesces duplicate pending events', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'same.md': '# Same' });
    const processor = new ScriptedProcessor();
    processor.delayMs = 40;
    const cortex = await openCortex({ processor });
    const root = await cortex.roots.add(vault);
    const file = path.join(root.path, 'same.md');
    await waitFor(() => processor.active === 1);
    for (let i = 0; i < 5; i++) cortex.queue.enqueue('index', file, root.id);
    expect(cortex.jobs.counts().pending).toBe(1);
    await drain(cortex);
    expect(processor.maxActive).toBe(1);
    expect(processor.calls).toEqual(['same.md', 'same.md']);
    await cortex.close();
  });

  it('recovers jobs interrupted by a crash on restart', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'a.md': '# A\nalpha', 'b.md': '# B\nbeta' });
    const dataDir = tempDir('data-');
    const first = await openCortex({ dataDir });
    first.queue.pause();
    const root = await first.roots.add(vault);
    // Simulate a crash: claim both jobs (status=running) and stop without completing them.
    for (const job of first.jobs.due(Date.now() + 1000, 10, new Set())) first.jobs.claim(job.id, Date.now());
    expect(first.jobs.counts()).toMatchObject({ running: 2, pending: 0 });
    await first.close();

    const second = await openCortex({ dataDir });
    await drain(second);
    expect(second.jobs.counts()).toMatchObject({ running: 0, pending: 0, failed: 0 });
    expect(second.store.listDocs({ rootId: root.id, limit: 10 }).map((d) => d.title).sort()).toEqual(['a', 'b']);
    await second.close();
  });

  it('turns an index job for a vanished file into a removal', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'gone.md': '# Gone' });
    const cortex = await openCortex();
    const root = await cortex.roots.add(vault);
    await drain(cortex);
    const file = path.join(root.path, 'gone.md');
    const { rmSync } = await import('node:fs');
    rmSync(file);
    cortex.queue.enqueue('index', file, root.id);
    await drain(cortex);
    expect(cortex.store.getDocByPath(file)).toBeNull();
    await cortex.close();
  });
});
