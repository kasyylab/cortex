import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileLogger, redact } from '../../src/application/logger';
import { maskSecret } from '../../src/application/settings';
import { readFileSync } from 'node:fs';
import { MemorySecretStore, cleanupTemps, drain, openCortex, tempDir, writeFiles } from '../helpers/env';

afterEach(cleanupTemps);

describe('settings and secrets', () => {
  it('stores API keys encrypted, never exposes them, and masks them', async () => {
    const cortex = await openCortex();
    const pub = await cortex.updateSettings({ llm: { provider: 'openai', apiKey: 'sk-live-ABCDEFGHIJKLMNOP1234' } });
    expect(pub.llm.hasApiKey).toBe(true);
    expect(pub.llm.apiKeyMasked).toBe('sk-…1234');
    expect(JSON.stringify(pub)).not.toContain('ABCDEFGHIJKLMNOP');
    const raw = cortex.db.get<{ value_json: string }>("SELECT value_json FROM settings WHERE key = 'cortex.settings'")?.value_json ?? '';
    expect(raw).not.toContain('sk-live');
    expect(raw).toContain('enc:');
    expect(cortex.settings.llmConfig().apiKey).toBe('sk-live-ABCDEFGHIJKLMNOP1234');
    const cleared = await cortex.updateSettings({ llm: { apiKey: '' } });
    expect(cleared.llm.hasApiKey).toBe(false);
    await cortex.close();
  });

  it('refuses to store keys when OS secret storage is unavailable', async () => {
    const cortex = await openCortex({ secretStore: new MemorySecretStore(false) });
    await expect(cortex.updateSettings({ llm: { apiKey: 'sk-abc' } })).rejects.toMatchObject({ code: 'SECRET_STORAGE_UNAVAILABLE' });
    expect(cortex.settings.toPublic().secretStorage.available).toBe(false);
    await cortex.close();
  });

  it('re-embeds everything when the embedding signature or chunking changes', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'a.md': '# A\nalpha beta', 'b.md': '# B\ngamma delta' });
    const cortex = await openCortex();
    await cortex.roots.add(vault);
    await drain(cortex);
    const before = cortex.store.metrics().chunks;
    expect(cortex.vectors.size).toBe(before);
    await cortex.updateSettings({ chunking: { maxChars: 300 } });
    expect(cortex.jobs.counts().pending + cortex.jobs.counts().running).toBeGreaterThan(0);
    await drain(cortex);
    expect(cortex.vectors.size).toBe(cortex.store.metrics().chunks);
    expect(cortex.store.getMeta('embedding_signature')).toBe(cortex.embeddingSignature());

    // Switching to an unreachable Ollama: vectors are cleared, jobs retry then fail, lexical search keeps working.
    await cortex.settings.update({ queue: { maxAttempts: 1 } });
    await cortex.updateSettings({ embedding: { provider: 'ollama', ollamaBaseUrl: 'http://127.0.0.1:1' } });
    expect(cortex.vectors.size).toBe(0);
    await drain(cortex);
    expect(cortex.jobs.counts().failed).toBe(2);
    const res = await cortex.search.search({ query: 'alpha', mode: 'hybrid', filters: {}, limit: 5 });
    expect(res.results[0]?.title).toBe('a');
    await cortex.close();
  });

  it('validates code chunk overlap', async () => {
    const cortex = await openCortex();
    await expect(cortex.updateSettings({ chunking: { codeMaxLines: 10, codeOverlapLines: 10 } })).rejects.toMatchObject({ code: 'VALIDATION' });
    await cortex.close();
  });

  it('tests the mock providers successfully', async () => {
    const cortex = await openCortex();
    expect(await cortex.testProvider('embedding')).toMatchObject({ ok: true, message: expect.stringContaining('512-dimensional') as string });
    expect((await cortex.testProvider('llm')).ok).toBe(true);
    await cortex.updateSettings({ llm: { provider: 'ollama', ollamaBaseUrl: 'http://127.0.0.1:1' } });
    const failed = await cortex.testProvider('llm');
    expect(failed.ok).toBe(false);
    expect(failed.message).toMatch(/refused|failed/i);
    await cortex.close();
  });
});

describe('log redaction', () => {
  it('never writes secrets to log files', () => {
    expect(maskSecret('short')).toBe('••••');
    expect(redact('key sk-proj-abcdefghijklmnop and Bearer abc.def "apiKey":"xyz123"')).toBe('key sk-pro[redacted] and Bearer [redacted] "apiKey":"[redacted]"');
    const dir = tempDir('logs-');
    const logger = createFileLogger(dir, { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined });
    logger.error('Provider failed', { authorization: 'Bearer sk-secret-value-123456', apiKey: 'sk-secret-value-123456' });
    const text = readFileSync(path.join(dir, 'cortex.log'), 'utf8');
    expect(text).toContain('Provider failed');
    expect(text).not.toContain('secret-value');
  });
});

describe('editor and chat settings', () => {
  it('defaults to auto-save after 1.5 s and 2 chunks per document, and persists changes', async () => {
    const dataDir = tempDir('data-');
    const cortex = await openCortex({ dataDir });
    expect(cortex.settings.toPublic().editor).toEqual({ autoSave: true, autoSaveDelayMs: 1500 });
    expect(cortex.settings.toPublic().chat.maxChunksPerDoc).toBe(2);
    const pub = await cortex.updateSettings({ editor: { autoSave: false }, chat: { maxChunksPerDoc: 3 } });
    expect(pub.editor).toEqual({ autoSave: false, autoSaveDelayMs: 1500 });
    await cortex.close();
    const reopened = await openCortex({ dataDir });
    expect(reopened.settings.toPublic().editor.autoSave).toBe(false);
    expect(reopened.settings.toPublic().chat.maxChunksPerDoc).toBe(3);
    await reopened.close();
  });
});
