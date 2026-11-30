import { CortexError } from '../../domain/errors';
import type { Embedder, LlmClient, LlmStreamRequest } from '../../ports';
import { joinUrl, requestJson, streamLines } from './http';

const BATCH = 64;

function authHeaders(apiKey: string | null): Record<string, string> {
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {};
}

/** OpenAI-compatible embeddings (OpenAI, OpenRouter, Gemini OpenAI-compat, Groq, LM Studio...). */
export class OpenAiEmbedder implements Embedder {
  readonly signature: string;
  dimensions = 0;

  constructor(private readonly baseUrl: string, private readonly model: string, private readonly apiKey: string | null) {
    this.signature = `openai:${baseUrl.replace(/\/+$/, '')}:${model}`;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH);
      const res = await requestJson<{ data?: { embedding: number[]; index: number }[] }>(joinUrl(this.baseUrl, '/embeddings'), {
        body: { model: this.model, input: batch },
        headers: authHeaders(this.apiKey),
        signal,
        timeoutMs: 120_000,
      });
      const data = [...(res.data ?? [])].sort((a, b) => a.index - b.index);
      if (data.length !== batch.length) throw new CortexError('PROVIDER_ERROR', `Embedding API returned ${data.length} vectors for ${batch.length} inputs`);
      for (const d of data) out.push(Float32Array.from(d.embedding));
    }
    if (out[0]) this.dimensions = out[0].length;
    return out;
  }
}

export class OpenAiLlm implements LlmClient {
  readonly label: string;

  constructor(private readonly baseUrl: string, private readonly model: string, private readonly apiKey: string | null) {
    this.label = `openai-compatible/${model}`;
  }

  async *stream(request: LlmStreamRequest): AsyncIterable<string> {
    const lines = streamLines(joinUrl(this.baseUrl, '/chat/completions'), {
      body: { model: this.model, messages: request.messages, stream: true, temperature: request.temperature ?? 0.2 },
      headers: authHeaders(this.apiKey),
      signal: request.signal,
    });
    for await (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      let msg: { choices?: { delta?: { content?: string | null } }[]; error?: { message?: string } };
      try {
        msg = JSON.parse(data) as typeof msg;
      } catch {
        continue;
      }
      if (msg.error) throw new CortexError('PROVIDER_ERROR', msg.error.message ?? 'Provider error');
      const token = msg.choices?.[0]?.delta?.content;
      if (token) yield token;
    }
  }
}

export async function listOpenAiModels(baseUrl: string, apiKey: string | null): Promise<string[]> {
  const res = await requestJson<{ data?: { id: string }[] }>(joinUrl(baseUrl, '/models'), { headers: authHeaders(apiKey), timeoutMs: 8000 });
  return (res.data ?? []).map((m) => m.id);
}
