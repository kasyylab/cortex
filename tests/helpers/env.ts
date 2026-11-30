import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Cortex, type CortexOptions } from '../../src/application/cortex';
import { silentLogger } from '../../src/application/logger';
import type { SecretStore } from '../../src/ports';

/** Test-only reversible "encryption" so settings tests can verify masking and round-trips. */
export class MemorySecretStore implements SecretStore {
  constructor(private readonly available = true) {}

  isAvailable(): Promise<boolean> {
    return Promise.resolve(this.available);
  }

  encrypt(plain: string): Promise<string> {
    return Promise.resolve(`enc:${Buffer.from(plain, 'utf8').reverse().toString('base64')}`);
  }

  decrypt(cipher: string): Promise<string> {
    if (!cipher.startsWith('enc:')) return Promise.reject(new Error('bad cipher'));
    return Promise.resolve(Buffer.from(cipher.slice(4), 'base64').reverse().toString('utf8'));
  }
}

const temps: string[] = [];

export function tempDir(prefix = 'cortex-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

export function cleanupTemps(): void {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
}

export function writeFiles(root: string, files: Record<string, string | Uint8Array>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

export async function openCortex(overrides: Partial<CortexOptions> = {}): Promise<Cortex> {
  return Cortex.open({
    dataDir: overrides.dataDir ?? tempDir('cortex-data-'),
    secretStore: new MemorySecretStore(),
    logger: silentLogger,
    watcherFactory: null,
    mockTokenDelayMs: 0,
    queue: { backoffBaseMs: 20, backoffMaxMs: 200 },
    ...overrides,
  });
}

export async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 10_000, intervalMs = 25): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** Waits until the queue has no pending or running jobs (including delayed retries). */
export async function drain(cortex: Cortex, timeoutMs = 20_000): Promise<void> {
  await waitFor(() => {
    const c = cortex.jobs.counts();
    return c.pending === 0 && c.running === 0;
  }, timeoutMs);
  await cortex.queue.whenIdle();
}
