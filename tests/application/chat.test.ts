import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Cortex } from '../../src/application/cortex';
import { INSUFFICIENT_EVIDENCE, extractCitations } from '../../src/domain/chat/rag';
import type { LlmClient } from '../../src/ports';
import type { ChatStreamEvent, MessageDto } from '../../src/shared/schemas';
import { cleanupTemps, drain, openCortex, tempDir, writeFiles } from '../helpers/env';

const SAMPLE = path.resolve(import.meta.dirname, '../../sample_vault');

afterEach(cleanupTemps);

async function withSample(overrides: Parameters<typeof openCortex>[0] = {}): Promise<Cortex> {
  const cortex = await openCortex(overrides);
  await cortex.roots.add(SAMPLE, 'sample', 'Sample');
  await drain(cortex);
  return cortex;
}

/** Sends a message and resolves with the final event once the stream ends. */
async function ask(cortex: Cortex, conversationId: string, text: string, strict = true): Promise<{ events: ChatStreamEvent[]; message: MessageDto }> {
  const events: ChatStreamEvent[] = [];
  const off = cortex.events.on('chat.stream', (e) => events.push(e));
  const { streamId } = cortex.chat.send({ conversationId, text, strict });
  await cortex.chat.idle();
  off();
  const final = events.filter((e) => e.streamId === streamId).pop();
  if (!final || (final.type !== 'done' && final.type !== 'error') || !final.message) throw new Error(`stream did not finish: ${JSON.stringify(final)}`);
  return { events: events.filter((e) => e.streamId === streamId), message: final.message };
}

describe('grounded RAG chat (end to end with the deterministic mock provider)', () => {
  it('streams an answer whose citations map to real retrieved chunks', async () => {
    const cortex = await withSample();
    const conv = cortex.chat.create({});
    const { events, message } = await ask(cortex, conv.id, 'How does reciprocal rank fusion combine rankings?');
    expect(events[0]?.type).toBe('trace');
    expect(events.filter((e) => e.type === 'token').length).toBeGreaterThan(3);
    expect(message.status).toBe('complete');
    expect(message.citations.length).toBeGreaterThan(0);
    expect(message.trace?.chunks.length).toBeGreaterThan(0);
    for (const c of message.citations) {
      expect(message.content).toContain(`[${c.index}]`);
      const chunk = cortex.store.getChunk(c.chunkId);
      expect(chunk, `citation [${c.index}] must reference a stored chunk`).not.toBeNull();
      expect(chunk?.docId).toBe(c.docId);
      expect(message.trace?.chunks[c.index - 1]?.chunkId).toBe(c.chunkId);
      // The sentence before each citation marker is literally present in the cited chunk.
      const sentence = message.content.split(`[${c.index}]`)[0]?.split(/(?<=\.)\s|Based on your notes:\s/).pop()?.trim() ?? '';
      const norm = (t: string): string =>
        t.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target).replace(/[*_`>]/g, '').replace(/\s+/g, ' ');
      expect(norm(chunk?.text ?? '')).toContain(norm(sentence).slice(0, 40));
    }
    expect(message.citations.some((c) => c.title === 'Reciprocal Rank Fusion' || c.title.includes('Hybrid'))).toBe(true);
    // Persisted with the conversation, titled from the first question.
    const detail = cortex.chat.get(conv.id);
    expect(detail.title).toBe('How does reciprocal rank fusion combine rankings?');
    expect(detail.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(detail.messages[1]?.citations).toEqual(message.citations);
    await cortex.close();
  });

  it('cites PDF chunks with their page number', async () => {
    const cortex = await withSample();
    const conv = cortex.chat.create({ scope: { kind: 'docs', rootIds: [], tags: [], docIds: [cortex.store.listDocs({ limit: 50, query: 'primer' })[0]?.id ?? ''] } });
    const { message } = await ask(cortex, conv.id, 'What are typical BM25 parameter values for k1 and b?');
    expect(message.citations.length).toBeGreaterThan(0);
    expect(message.citations.every((c) => c.pageStart !== null)).toBe(true);
    expect(message.citations[0]?.pageStart).toBe(1);
    await cortex.close();
  });

  it('refuses without evidence in strict mode and never calls the LLM when retrieval is empty', async () => {
    const cortex = await withSample();
    let llmCalls = 0;
    const spy = cortex.llm.bind(cortex);
    cortex.llm = () => {
      llmCalls++;
      return spy();
    };
    const conv = cortex.chat.create({ scope: { kind: 'tags', rootIds: [], tags: ['does-not-exist'], docIds: [] } });
    const { message } = await ask(cortex, conv.id, 'What is the capital of France?');
    expect(message.content).toBe(INSUFFICIENT_EVIDENCE);
    expect(message.citations).toEqual([]);
    expect(message.trace?.chunks).toEqual([]);
    // The LLM client is created once per generation, but no completion was requested.
    expect(llmCalls).toBe(1);

    const all = cortex.chat.create({});
    const unrelated = await ask(cortex, all.id, 'quantum chromodynamics gluon confinement');
    expect(unrelated.message.content).toBe(INSUFFICIENT_EVIDENCE);
    await cortex.close();
  });

  it('scopes retrieval to tags and documents', async () => {
    const cortex = await withSample();
    const conv = cortex.chat.create({ scope: { kind: 'tags', rootIds: [], tags: ['architecture'], docIds: [] } });
    const { message } = await ask(cortex, conv.id, 'How are events and read models related?');
    const titles = new Set(message.trace?.chunks.map((c) => c.title));
    expect([...titles].every((t) => t === 'Event Sourcing' || t === 'CQRS')).toBe(true);
    expect(message.citations.length).toBeGreaterThan(0);
    await cortex.close();
  });

  it('rewrites follow-up questions using conversation history and sends history to the LLM', async () => {
    const cortex = await withSample();
    const conv = cortex.chat.create({});
    await ask(cortex, conv.id, 'Tell me about the Zettelkasten method');
    const { message } = await ask(cortex, conv.id, 'Who made it famous?');
    expect(message.trace?.rewritten).toBe(true);
    expect(message.trace?.searchQuery.toLowerCase()).toContain('zettelkasten');

    expect(message.content).toMatch(/Luhmann/);
    expect(cortex.chat.get(conv.id).messages).toHaveLength(4);
    await cortex.close();
  });

  it('stops generation on request and persists the partial answer as stopped', async () => {
    const cortex = await withSample({ mockTokenDelayMs: 25 });
    const conv = cortex.chat.create({});
    const tokens: string[] = [];
    const off = cortex.events.on('chat.stream', (e) => {
      if (e.type === 'token') {
        tokens.push(e.token);
        if (tokens.length === 3) cortex.chat.stop(e.streamId);
      }
    });
    const sent = cortex.chat.send({ conversationId: conv.id, text: 'Explain spaced repetition scheduling intervals', strict: true });
    await cortex.chat.idle();
    off();
    const saved = cortex.chat.get(conv.id).messages.find((m) => m.id === sent.assistantMessageId);
    expect(saved?.status).toBe('stopped');
    expect(saved?.content).toBe(tokens.join('').replace(/[ \t]+([.,;:!?])/g, '$1'));
    expect(tokens.length).toBeLessThan(10);
    await cortex.close();
  });

  it('removes citations that do not map to retrieved chunks and reports them in the trace', async () => {
    const cortex = await withSample();
    const fake: LlmClient = {
      label: 'fake/hallucinating',
      // eslint-disable-next-line @typescript-eslint/require-await
      async *stream() {
        yield 'Fusion uses ranks [1]. It was invented on the moon [42]. ';
        yield 'See also [2, 99].';
      },
    };
    cortex.llm = () => fake;
    const conv = cortex.chat.create({});
    const { message } = await ask(cortex, conv.id, 'reciprocal rank fusion');
    expect(message.content).toBe('Fusion uses ranks [1]. It was invented on the moon. See also [2].');
    expect(message.trace?.invalidCitations).toEqual([42, 99]);
    expect(message.citations.map((c) => c.index)).toEqual([1, 2]);
    await cortex.close();
  });

  it('marks failed generations as errors and recovers interrupted streams on restart', async () => {
    const dataDir = tempDir('data-');
    const cortex = await openCortex({ dataDir });
    await cortex.roots.add(SAMPLE, 'sample', 'Sample');
    await drain(cortex);
    cortex.llm = () => ({
      label: 'broken',
      // eslint-disable-next-line @typescript-eslint/require-await, require-yield
      async *stream() {
        throw new Error('model not found');
      },
    });
    const conv = cortex.chat.create({});
    const { message, events } = await ask(cortex, conv.id, 'spaced repetition');
    expect(message.status).toBe('error');
    expect(message.content).toContain('model not found');
    expect(events.at(-1)?.type).toBe('error');
    // Simulate a crash mid-stream.
    cortex.db.run("UPDATE messages SET status = 'streaming' WHERE id = ?", [message.id]);
    await cortex.close();
    const reopened = await openCortex({ dataDir });
    expect(reopened.chat.get(conv.id).messages.find((m) => m.id === message.id)?.status).toBe('stopped');
    await reopened.close();
  });
});

describe('citation extraction', () => {
  it('handles grouped citations, punctuation, and out-of-range numbers', () => {
    expect(extractCitations('A [1][2]. B [1, 3]. C [0] [7].', 3)).toEqual({ content: 'A [1][2]. B [1][3]. C.', used: [1, 2, 3], invalid: [0, 7] });
    expect(extractCitations('No citations here.', 0)).toEqual({ content: 'No citations here.', used: [], invalid: [] });
  });
});

describe('chat retrieval diversity and answer actions', () => {
  it('caps chunks per document so one long document cannot crowd out other notes', async () => {
    const vault = tempDir('vault-');
    const sections = Array.from({ length: 12 }, (_, i) => `## Part ${i}\n\nThe flux capacitor calibration step ${i} requires careful flux capacitor alignment.`).join('\n\n');
    writeFiles(vault, {
      'manual.md': `# Manual\n\n${sections}`,
      ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`note-${i}.md`, `# Note ${i}\n\nOur flux capacitor needed calibration again (log ${i}).`])),
    });
    const cortex = await openCortex();
    await cortex.roots.add(vault);
    await drain(cortex);
    const perDoc = (m: MessageDto): Map<string, number> => {
      const counts = new Map<string, number>();
      for (const c of m.trace?.chunks ?? []) counts.set(c.title, (counts.get(c.title) ?? 0) + 1);
      return counts;
    };
    const conv = cortex.chat.create({});
    const capped = (await ask(cortex, conv.id, 'flux capacitor calibration alignment')).message;
    expect(capped.trace?.chunks).toHaveLength(6);
    expect(perDoc(capped).get('manual')).toBe(2);
    // 6 slots: 2 from the long manual, the other 4 from distinct short notes.
    expect(perDoc(capped).size).toBe(5);
    expect([...perDoc(capped).values()].filter((n) => n === 1)).toHaveLength(4);

    await cortex.updateSettings({ chat: { maxChunksPerDoc: 6 } });
    const loose = (await ask(cortex, cortex.chat.create({}).id, 'flux capacitor calibration alignment')).message;
    expect(perDoc(loose).get('manual')).toBeGreaterThan(2);
    await cortex.close();
  });

  it('regenerates only the latest answer, replacing it in the conversation', async () => {
    const cortex = await withSample();
    const conv = cortex.chat.create({});
    const first = (await ask(cortex, conv.id, 'What is the forgetting curve?')).message;
    const second = (await ask(cortex, conv.id, 'How does spaced repetition schedule reviews?')).message;
    expect(() => cortex.chat.regenerate({ messageId: first.id, strict: true })).toThrow(expect.objectContaining({ code: 'VALIDATION' }) as Error);
    const events: ChatStreamEvent[] = [];
    const off = cortex.events.on('chat.stream', (e) => events.push(e));
    const { assistantMessageId } = cortex.chat.regenerate({ messageId: second.id, strict: true });
    await cortex.chat.idle();
    off();
    const messages = cortex.chat.get(conv.id).messages;
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(messages.some((m) => m.id === second.id)).toBe(false);
    const regenerated = messages[3];
    expect(regenerated?.id).toBe(assistantMessageId);
    expect(regenerated?.status).toBe('complete');
    expect(regenerated?.trace?.question).toBe('How does spaced repetition schedule reviews?');
    expect(events.at(-1)).toMatchObject({ type: 'done', messageId: assistantMessageId });
    expect(() => cortex.chat.regenerate({ messageId: messages[2]?.id ?? '', strict: true })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }) as Error);
    await cortex.close();
  });

  it('saves an answer as an Inbox note whose citations become resolvable [[wikilinks]]', async () => {
    const cortex = await withSample();
    const conv = cortex.chat.create({});
    const { message } = await ask(cortex, conv.id, 'How does reciprocal rank fusion combine rankings?');
    expect(message.citations.length).toBeGreaterThan(0);
    const note = await cortex.saveAnswerAsNote(message.id);
    expect(note.title).toBe('How does reciprocal rank fusion combine rankings');
    expect(note.tags).toEqual(['chat-answer']);
    const text = (await cortex.docs.get(note.id)).content;
    expect(text).not.toMatch(/\[\d+\]/);
    expect(text).toContain('## Sources');
    for (const c of message.citations) {
      expect(cortex.graph.backlinks(c.docId).map((b) => b.docId), `[[link]] to ${c.title}`).toContain(note.id);
    }
    await cortex.close();
  });
});
