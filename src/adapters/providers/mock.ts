import { HASH_EMBEDDING_DIMENSIONS, hashEmbed } from '../../domain/embedding/hashEmbedding';
import { REWRITE_MARKER, extractiveAnswer, parseContextFromPrompt, systemPrompt } from '../../domain/chat/rag';
import { contentTerms } from '../../domain/text';
import { CortexError } from '../../domain/errors';
import type { Embedder, LlmClient, LlmStreamRequest } from '../../ports';

export class MockEmbedder implements Embedder {
  readonly dimensions = HASH_EMBEDDING_DIMENSIONS;
  readonly signature = `mock:hash-embedding:${HASH_EMBEDDING_DIMENSIONS}`;

  embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    if (signal?.aborted) return Promise.reject(new CortexError('ABORTED', 'Embedding aborted'));
    return Promise.resolve(texts.map((t) => hashEmbed(t, this.dimensions)));
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Deterministic offline LLM. It answers extractively from the numbered context in the prompt and
 * streams word-sized tokens with an optional delay (so Stop Generation can be exercised).
 */
export class MockLlm implements LlmClient {
  readonly label = 'mock/extractive';

  constructor(private readonly tokenDelayMs = 12) {}

  async *stream(request: LlmStreamRequest): AsyncIterable<string> {
    const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
    const last = [...request.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    let answer: string;
    if (system.startsWith(REWRITE_MARKER)) {
      answer = this.rewrite(last);
    } else {
      const strict = system === systemPrompt(true);
      const question = last.includes('Question:') ? last.slice(last.lastIndexOf('Question:') + 'Question:'.length).trim() : last;
      answer = extractiveAnswer(question, parseContextFromPrompt(last), strict);
    }
    const tokens = answer.match(/\S+\s*/g) ?? [];
    for (const token of tokens) {
      if (request.signal.aborted) return;
      await sleep(this.tokenDelayMs, request.signal);
      if (request.signal.aborted) return;
      yield token;
    }
  }

  /** Standalone query = final question plus content terms of the previous user turn. */
  private rewrite(prompt: string): string {
    const final = /Final user question: (.*)$/m.exec(prompt)?.[1]?.trim() ?? '';
    const previousUser = [...prompt.matchAll(/^User: (.*)$/gm)].map((m) => m[1] ?? '').pop() ?? '';
    const extra = contentTerms(previousUser).filter((t) => !contentTerms(final).includes(t)).slice(0, 6);
    return [final, ...extra].join(' ').trim();
  }
}
