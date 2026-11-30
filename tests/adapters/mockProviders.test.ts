import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { MockEmbedder, MockLlm } from '../../src/adapters/providers/mock';
import { buildRagMessages, buildRewriteMessages, INSUFFICIENT_EVIDENCE, type ContextChunk } from '../../src/domain/chat/rag';
import { cosine, norm } from '../../src/domain/search/vector';

async function collect(it: AsyncIterable<string>): Promise<string> {
  let s = '';
  for await (const t of it) s += t;
  return s;
}

describe('MockEmbedder', () => {
  const embedder = new MockEmbedder();

  it('is deterministic and unit-length', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 200 }), async (text) => {
        const [a] = await embedder.embed([text]);
        const [b] = await embedder.embed([text]);
        expect(a).toEqual(b);
        const n = norm(a ?? new Float32Array());
        expect(n === 0 || Math.abs(n - 1) < 1e-5).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('ranks related text above unrelated text, ignoring diacritics', async () => {
    const [q, related, unrelated, folded] = await embedder.embed([
      'spaced repetition flashcards memory',
      'Spaced repetition schedules flashcards to strengthen long-term memory.',
      'Kubernetes pods are scheduled onto cluster nodes.',
      'Brașov și Râșnov',
    ]);
    const [plain] = await embedder.embed(['Brasov si Rasnov']);
    expect(cosine(q!, related!)).toBeGreaterThan(cosine(q!, unrelated!));
    expect(cosine(folded!, plain!)).toBeCloseTo(1, 5);
  });
});

describe('MockLlm', () => {
  const contexts: ContextChunk[] = [
    { index: 1, chunkId: 'c1', docId: 'd1', title: 'Spaced Repetition', headingPath: 'Spaced Repetition', pageStart: null, text: 'Spaced repetition reviews material at increasing intervals to fight the forgetting curve.' },
    { index: 2, chunkId: 'c2', docId: 'd2', title: 'Cooking', headingPath: 'Cooking', pageStart: null, text: 'Sourdough bread needs a lively starter and a long fermentation.' },
  ];

  it('answers extractively with valid citations', async () => {
    const llm = new MockLlm(0);
    const answer = await collect(llm.stream({ messages: buildRagMessages({ history: [], question: 'How does spaced repetition fight forgetting?', contexts, strict: true }), signal: new AbortController().signal }));
    expect(answer).toContain('[1]');
    expect(answer).not.toContain('[2]');
    expect(answer).not.toContain('[3]');
  });

  it('reports insufficient evidence in strict mode when nothing matches', async () => {
    const llm = new MockLlm(0);
    const answer = await collect(llm.stream({ messages: buildRagMessages({ history: [], question: 'What is quantum chromodynamics?', contexts, strict: true }), signal: new AbortController().signal }));
    expect(answer.trim()).toBe(INSUFFICIENT_EVIDENCE);
  });

  it('does not treat a sentence that merely quotes a long question as evidence', async () => {
    const llm = new MockLlm(0);
    const quoting: ContextChunk[] = [
      { index: 1, chunkId: 'q', docId: 'r', title: 'README', headingPath: 'README', pageStart: null, text: 'Try asking the chat: "how does spaced repetition fight forgetting" and click a citation.' },
      { ...(contexts[0] as ContextChunk), index: 2 },
    ];
    const answer = await collect(llm.stream({ messages: buildRagMessages({ history: [], question: 'How does spaced repetition fight forgetting?', contexts: quoting, strict: true }), signal: new AbortController().signal }));
    expect(answer).toContain('[2]');
    expect(answer).not.toContain('[1]');
  });

  it('stops streaming when aborted', async () => {
    const llm = new MockLlm(5);
    const controller = new AbortController();
    let tokens = 0;
    for await (const _t of llm.stream({ messages: buildRagMessages({ history: [], question: 'spaced repetition forgetting curve intervals', contexts, strict: true }), signal: controller.signal })) {
      tokens++;
      if (tokens === 2) controller.abort();
    }
    expect(tokens).toBe(2);
  });

  it('rewrites follow-up questions using the previous user turn', async () => {
    const llm = new MockLlm(0);
    const rewrite = await collect(
      llm.stream({
        messages: buildRewriteMessages(
          [
            { role: 'user', content: 'Tell me about the Zettelkasten method' },
            { role: 'assistant', content: 'It is a note-taking system [1].' },
          ],
          'Who invented it?',
        ),
        signal: new AbortController().signal,
      }),
    );
    expect(rewrite.toLowerCase()).toContain('zettelkasten');
    expect(rewrite).toContain('Who invented it?');
  });
});
