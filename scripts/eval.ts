import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Cortex } from '../src/application/cortex';
import { formatReport } from '../src/application/eval/evalService';
import { consoleLogger } from '../src/application/logger';
import type { SecretStore } from '../src/ports';

/**
 * Retrieval benchmark CLI: indexes a vault into a throw-away database and prints Recall@5,
 * Recall@10, MRR, and NDCG@10 for lexical, vector, and hybrid retrieval.
 *
 *   npm run eval
 *   npm run eval -- --vault ./my-vault --dataset ./my-vault/eval.jsonl
 *   npm run eval -- --provider ollama --model nomic-embed-text
 *   OPENAI_API_KEY=... npm run eval -- --provider openai --model text-embedding-3-small
 */
const { values } = parseArgs({
  options: {
    vault: { type: 'string', default: path.join(import.meta.dirname, '..', 'sample_vault') },
    dataset: { type: 'string' },
    provider: { type: 'string', default: 'mock' },
    model: { type: 'string' },
    'base-url': { type: 'string' },
    json: { type: 'boolean', default: false },
  },
});

const provider = values.provider as 'mock' | 'ollama' | 'openai';
if (!['mock', 'ollama', 'openai'].includes(provider)) {
  console.error(`Unknown provider "${values.provider}" (use mock, ollama, or openai)`);
  process.exit(2);
}

/** The CLI keeps the API key in memory only, so the "cipher" is the key itself. */
const envSecrets: SecretStore = { isAvailable: () => Promise.resolve(true), encrypt: (s) => Promise.resolve(s), decrypt: (s) => Promise.resolve(s) };

const dataDir = mkdtempSync(path.join(tmpdir(), 'cortex-eval-'));
const cortex = await Cortex.open({ dataDir, secretStore: envSecrets, logger: consoleLogger, watcherFactory: null });
try {
  if (provider !== 'mock') {
    await cortex.updateSettings({
      embedding: {
        provider,
        ...(values.model ? { embeddingModel: values.model } : {}),
        ...(values['base-url'] ? (provider === 'ollama' ? { ollamaBaseUrl: values['base-url'] } : { openaiBaseUrl: values['base-url'] }) : {}),
        ...(provider === 'openai' && process.env['OPENAI_API_KEY'] ? { apiKey: process.env['OPENAI_API_KEY'] } : {}),
      },
    });
  }
  const vault = path.resolve(values.vault);
  const dataset = path.resolve(values.dataset ?? path.join(vault, 'eval', 'retrieval.jsonl'));
  const started = Date.now();
  const root = await cortex.roots.add(vault, 'sample', 'Eval vault');
  for (;;) {
    const c = cortex.jobs.counts();
    if (c.pending === 0 && c.running === 0) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  await cortex.queue.whenIdle();
  const failed = cortex.jobs.list('failed', 50);
  const m = cortex.store.metrics();
  console.log(`Indexed ${m.documents} documents / ${m.chunks} chunks in ${Date.now() - started} ms${failed.length ? ` (${failed.length} failed)` : ''}`);
  for (const f of failed) console.log(`  failed: ${f.path}: ${f.lastError ?? ''}`);
  const report = await cortex.evals.run(dataset, { rootId: root.id });
  console.log(values.json ? JSON.stringify(report, null, 2) : `\n${formatReport(report)}`);
} finally {
  await cortex.close();
  rmSync(dataDir, { recursive: true, force: true });
}
