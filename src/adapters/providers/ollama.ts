import { CortexError } from '../../domain/errors';
import type { Embedder, LlmClient, LlmStreamRequest } from '../../ports';
import { joinUrl, requestJson, streamLines } from './http';

const BATCH = 32;

export class OllamaEmbedder implements Embedder {
  readonly signature: string;
  dimensions = 0;

  constructor(private readonly baseUrl: string, private readonly model: string) {
    this.signature = `ollama:${model}`;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH);
      const res = await requestJson<{ embeddings?: number[][] }>(joinUrl(this.baseUrl, '/api/embed'), { body: { model: this.model, input: batch, truncate: true }, signal, timeoutMs: 120_000 });
      if (!Array.isArray(res.embeddings) || res.embeddings.length !== batch.length) throw new CortexError('PROVIDER_ERROR', `Ollama returned ${res.embeddings?.length ?? 0} embeddings for ${batch.length} inputs`);
      for (const e of res.embeddings) out.push(Float32Array.from(e));
    }
    if (out[0]) this.dimensions = out[0].length;
    return out;
  }
}

export class OllamaLlm implements LlmClient {
  readonly label: string;

  constructor(private readonly baseUrl: string, private readonly model: string) {
    this.label = `ollama/${model}`;
  }

  async *stream(request: LlmStreamRequest): AsyncIterable<string> {
    const lines = streamLines(joinUrl(this.baseUrl, '/api/chat'), {
      body: { model: this.model, messages: request.messages, stream: true, options: { temperature: request.temperature ?? 0.2 } },
      signal: request.signal,
    });
    for await (const line of lines) {
      let msg: { message?: { content?: string }; done?: boolean; error?: string };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        continue;
      }
      if (msg.error) throw new CortexError('PROVIDER_ERROR', `Ollama: ${msg.error}`);
      const token = msg.message?.content;
      if (token) yield token;
      if (msg.done) return;
    }
  }
}

export async function detectOllama(baseUrl: string): Promise<{ running: boolean; models: string[]; error: string | null }> {
  try {
    const res = await requestJson<{ models?: { name?: string }[] }>(joinUrl(baseUrl, '/api/tags'), { timeoutMs: 2500 });
    return { running: true, models: (res.models ?? []).map((m) => m.name ?? '').filter(Boolean).sort(), error: null };
  } catch (err) {
    return { running: false, models: [], error: err instanceof Error ? err.message : String(err) };
  }
}
