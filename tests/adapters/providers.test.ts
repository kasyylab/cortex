import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OllamaEmbedder, OllamaLlm, detectOllama } from '../../src/adapters/providers/ollama';
import { OpenAiEmbedder, OpenAiLlm, listOpenAiModels } from '../../src/adapters/providers/openai';

interface Seen {
  path: string;
  auth: string | undefined;
  body: unknown;
}

let server: http.Server;
let base = '';
const seen: Seen[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const body: unknown = raw ? JSON.parse(raw) : null;
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body });
      const b = body as { input?: string[]; model?: string; messages?: { content: string }[] } | null;
      switch (req.url) {
        case '/api/tags':
          res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }, { name: 'nomic-embed-text:latest' }] }));
          return;
        case '/api/embed':
          if (b?.model === 'missing') {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'model "missing" not found, try pulling it first' }));
            return;
          }
          res.end(JSON.stringify({ embeddings: (b?.input ?? []).map((t, i) => [t.length, i, 1]) }));
          return;
        case '/api/chat': {
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          const words = ['Grounded ', 'answer ', '[1]', '.'];
          let i = 0;
          const timer = setInterval(() => {
            if (i < words.length) res.write(`${JSON.stringify({ message: { role: 'assistant', content: words[i++] }, done: false })}\n`);
            else {
              res.end(`${JSON.stringify({ message: { content: '' }, done: true })}\n`);
              clearInterval(timer);
            }
          }, 5);
          res.on('close', () => clearInterval(timer));
          return;
        }
        case '/v1/embeddings':
          if (req.headers.authorization !== 'Bearer sk-test-123456789') {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
            return;
          }
          // Deliberately out of order: the adapter must sort by index.
          res.end(JSON.stringify({ data: (b?.input ?? []).map((t, i) => ({ index: i, embedding: [i, t.length] })).reverse() }));
          return;
        case '/v1/chat/completions': {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const parts = ['Hello', ' from', ' SSE', ' [2]'];
          for (const p of parts) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
          res.write(': keep-alive comment\n\n');
          res.end('data: [DONE]\n\n');
          return;
        }
        case '/v1/models':
          res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }, { id: 'text-embedding-3-small' }] }));
          return;
        case '/slow/api/chat': {
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          const timer = setInterval(() => res.write(`${JSON.stringify({ message: { content: 'tick ' }, done: false })}\n`), 10);
          res.on('close', () => clearInterval(timer));
          return;
        }
        default:
          res.writeHead(404);
          res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

async function collect(it: AsyncIterable<string>): Promise<string> {
  let s = '';
  for await (const t of it) s += t;
  return s;
}

describe('Ollama adapter', () => {
  it('embeds in batches and records dimensions', async () => {
    const e = new OllamaEmbedder(base, 'nomic-embed-text');
    const texts = Array.from({ length: 70 }, (_, i) => `text ${i}`);
    const vectors = await e.embed(texts);
    expect(vectors).toHaveLength(70);
    expect(Array.from(vectors[69] ?? [])).toEqual([7, 5, 1]);
    expect(e.dimensions).toBe(3);
    expect(e.signature).toBe('ollama:nomic-embed-text');
    expect(seen.filter((s) => s.path === '/api/embed').length).toBeGreaterThanOrEqual(3);
  });

  it('surfaces server errors clearly', async () => {
    await expect(new OllamaEmbedder(base, 'missing').embed(['x'])).rejects.toThrow(/model "missing" not found/);
    await expect(new OllamaEmbedder('http://127.0.0.1:1', 'x').embed(['x'])).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });

  it('streams NDJSON chat tokens and supports abort', async () => {
    const llm = new OllamaLlm(base, 'qwen2.5:7b');
    expect(await collect(llm.stream({ messages: [{ role: 'user', content: 'hi' }], signal: new AbortController().signal }))).toBe('Grounded answer [1].');
    const req = seen.filter((s) => s.path === '/api/chat').pop()?.body as { stream: boolean; model: string };
    expect(req).toMatchObject({ stream: true, model: 'qwen2.5:7b' });

    const slow = new OllamaLlm(`${base}/slow`, 'qwen2.5:7b');
    const controller = new AbortController();
    let n = 0;
    for await (const _t of slow.stream({ messages: [{ role: 'user', content: 'go' }], signal: controller.signal })) {
      if (++n === 3) controller.abort();
    }
    expect(n).toBe(3);
  });

  it('detects a running server and lists installed models', async () => {
    expect(await detectOllama(base)).toEqual({ running: true, models: ['nomic-embed-text:latest', 'qwen2.5:7b'], error: null });
    const down = await detectOllama('http://127.0.0.1:1');
    expect(down.running).toBe(false);
    expect(down.error).toMatch(/refused|failed/i);
  });
});

describe('OpenAI-compatible adapter', () => {
  it('sends the bearer key, orders embeddings by index, and reports auth errors', async () => {
    const e = new OpenAiEmbedder(`${base}/v1`, 'text-embedding-3-small', 'sk-test-123456789');
    const v = await e.embed(['a', 'bbb']);
    expect(v.map((x) => Array.from(x))).toEqual([[0, 1], [1, 3]]);
    expect(seen.filter((s) => s.path === '/v1/embeddings').pop()?.auth).toBe('Bearer sk-test-123456789');
    await expect(new OpenAiEmbedder(`${base}/v1/`, 'm', 'wrong').embed(['a'])).rejects.toThrow(/HTTP 401.*Incorrect API key/);
  });

  it('streams SSE deltas until [DONE]', async () => {
    const llm = new OpenAiLlm(`${base}/v1`, 'gpt-4o-mini', null);
    expect(await collect(llm.stream({ messages: [{ role: 'user', content: 'hi' }], signal: new AbortController().signal }))).toBe('Hello from SSE [2]');
    expect(seen.filter((s) => s.path === '/v1/chat/completions').pop()?.auth).toBeUndefined();
  });

  it('lists models for connection tests', async () => {
    expect(await listOpenAiModels(`${base}/v1`, null)).toEqual(['gpt-4o-mini', 'text-embedding-3-small']);
  });
});
