import { stringify } from 'yaml';
import { diversifyByDocument } from '../../domain/search/diversify';
import { INSUFFICIENT_EVIDENCE, buildRagMessages, citationsToWikilinks, buildRewriteMessages, extractCitations, sanitizeRewrite, type ChatTurn, type ContextChunk } from '../../domain/chat/rag';
import { CortexError, errorMessage } from '../../domain/errors';
import { collapseWhitespace } from '../../domain/text';
import type { SearchFilters } from '../../domain/types';
import type { LlmClient, Logger } from '../../ports';
import type { ChatRepo } from '../../adapters/sqlite/chatRepo';
import type { Store } from '../../adapters/sqlite/store';
import type { ChatScope, Citation, ConversationDetail, ConversationDto, MessageDto, RetrievalTrace } from '../../shared/schemas';
import type { EventBus } from '../events';
import { newId } from '../ids';
import type { SearchService } from '../search/searchService';

export interface ChatDeps {
  repo: ChatRepo;
  store: Store;
  search: SearchService;
  events: EventBus;
  logger: Logger;
  llm: () => LlmClient;
  embeddingLabel: () => string;
  topK: () => number;
  /** Maximum chunks from one document in the chat context. */
  maxChunksPerDoc: () => number;
  queryRewrite: () => boolean;
  now?: () => number;
}

export const DEFAULT_SCOPE: ChatScope = { kind: 'all', rootIds: [], tags: [], docIds: [] };

export function scopeToFilters(scope: ChatScope): SearchFilters {
  switch (scope.kind) {
    case 'all':
      return {};
    case 'roots':
      return { rootIds: scope.rootIds };
    case 'tags':
      return { anyTags: scope.tags };
    case 'docs':
      return { docIds: scope.docIds };
  }
}

async function collect(stream: AsyncIterable<string>, maxChars: number): Promise<string> {
  let out = '';
  for await (const t of stream) {
    out += t;
    if (out.length > maxChars) break;
  }
  return out;
}

/**
 * Grounded RAG chat: (optional) context-aware query rewrite → scoped hybrid retrieval → numbered
 * context prompt → streamed answer → citation validation → persistence. Every step is traced.
 */
export class ChatService {
  private readonly streams = new Map<string, AbortController>();
  private readonly running = new Set<Promise<void>>();
  private readonly now: () => number;

  constructor(private readonly deps: ChatDeps) {
    this.now = deps.now ?? Date.now;
    deps.repo.recoverStreaming();
  }

  list(): ConversationDto[] {
    return this.deps.repo.list();
  }

  get(id: string): ConversationDetail {
    const c = this.deps.repo.get(id);
    if (!c) throw new CortexError('NOT_FOUND', 'Conversation not found');
    return { ...c, messages: this.deps.repo.messages(id) };
  }

  create(input: { title?: string; scope?: ChatScope }): ConversationDto {
    const id = newId();
    this.deps.repo.create({ id, title: input.title?.trim() || 'New chat', scope: input.scope ?? DEFAULT_SCOPE, now: this.now() });
    return this.deps.repo.get(id) as ConversationDto;
  }

  delete(id: string): void {
    this.deps.repo.delete(id);
  }

  setScope(id: string, scope: ChatScope): ConversationDto {
    if (!this.deps.repo.get(id)) throw new CortexError('NOT_FOUND', 'Conversation not found');
    this.deps.repo.update(id, { scope, now: this.now() });
    return this.deps.repo.get(id) as ConversationDto;
  }

  stop(streamId: string): void {
    this.streams.get(streamId)?.abort();
  }

  /** Resolves when all in-flight generations have finished (tests, shutdown). */
  async idle(): Promise<void> {
    await Promise.allSettled([...this.running]);
  }

  async shutdown(): Promise<void> {
    for (const c of this.streams.values()) c.abort();
    await this.idle();
  }

  send(input: { conversationId: string; text: string; strict: boolean }): { streamId: string; userMessage: MessageDto; assistantMessageId: string } {
    const conversation = this.deps.repo.get(input.conversationId);
    if (!conversation) throw new CortexError('NOT_FOUND', 'Conversation not found');
    const history = this.deps.repo.messages(conversation.id).filter((m) => m.status !== 'streaming' && m.content.trim() !== '');
    const now = this.now();
    const userMessage: MessageDto = { id: newId(), conversationId: conversation.id, role: 'user', content: input.text, status: 'complete', citations: [], trace: null, createdAt: now };
    this.deps.repo.insertMessage(userMessage);
    const title = conversation.title === 'New chat' && history.length === 0 ? collapseWhitespace(input.text).slice(0, 60) : undefined;
    this.deps.repo.update(conversation.id, { title, now });
    const started = this.start(conversation, history, input.text, input.strict, now + 1);
    return { ...started, userMessage };
  }

  /**
   * Replaces the latest assistant answer with a fresh one for the same question (same history,
   * current settings and scope). Only the last message of a conversation can be regenerated.
   */
  regenerate(input: { messageId: string; strict: boolean }): { streamId: string; assistantMessageId: string } {
    const message = this.deps.repo.getMessage(input.messageId);
    if (!message || message.role !== 'assistant') throw new CortexError('NOT_FOUND', 'Answer not found');
    if (message.status === 'streaming') throw new CortexError('CONFLICT', 'This answer is still being generated');
    const conversation = this.deps.repo.get(message.conversationId);
    if (!conversation) throw new CortexError('NOT_FOUND', 'Conversation not found');
    const all = this.deps.repo.messages(conversation.id);
    const idx = all.findIndex((m) => m.id === message.id);
    const question = all[idx - 1];
    if (idx !== all.length - 1 || !question || question.role !== 'user') throw new CortexError('VALIDATION', 'Only the latest answer can be regenerated');
    this.deps.repo.deleteMessage(message.id);
    const history = all.slice(0, idx - 1).filter((m) => m.status !== 'streaming' && m.content.trim() !== '');
    const now = this.now();
    this.deps.repo.update(conversation.id, { now });
    return this.start(conversation, history, question.content, input.strict, Math.max(now, question.createdAt + 1));
  }

  private start(conversation: ConversationDto, history: MessageDto[], question: string, strict: boolean, createdAt: number): { streamId: string; assistantMessageId: string } {
    const assistant: MessageDto = { id: newId(), conversationId: conversation.id, role: 'assistant', content: '', status: 'streaming', citations: [], trace: null, createdAt };
    this.deps.repo.insertMessage(assistant);
    const streamId = newId();
    const controller = new AbortController();
    this.streams.set(streamId, controller);
    const job = this.generate({ streamId, conversation, history, question, strict, assistantId: assistant.id, signal: controller.signal }).finally(() => {
      this.streams.delete(streamId);
      this.running.delete(job);
    });
    this.running.add(job);
    return { streamId, assistantMessageId: assistant.id };
  }

  /**
   * Markdown note for an answer: the question as title, citations turned into [[wikilinks]] to the
   * cited notes (with #heading when the chunk came from a Markdown section), and a Sources list.
   */
  answerAsNote(messageId: string): { title: string; content: string } {
    const message = this.deps.repo.getMessage(messageId);
    if (!message || message.role !== 'assistant' || message.status === 'streaming') throw new CortexError('NOT_FOUND', 'Answer not found');
    const all = this.deps.repo.messages(message.conversationId);
    const question = all.slice(0, all.findIndex((m) => m.id === messageId)).reverse().find((m) => m.role === 'user')?.content ?? 'Chat answer';
    const links = new Map<number, string>();
    for (const c of message.citations) {
      const doc = this.deps.store.getDoc(c.docId);
      let target = c.title;
      if (doc) {
        const file = doc.path.split(/[\\/]/).pop() ?? doc.title;
        target = doc.fileType === 'markdown' ? file.replace(/\.(md|markdown)$/i, '') : file;
        const segments = c.headingPath.split(' > ');
        const heading = segments.length > 1 ? segments[segments.length - 1] : undefined;
        if (doc.fileType === 'markdown' && heading && heading !== doc.title) target = `${target}#${heading}`;
      }
      links.set(c.index, `[[${target.replace(/[[\]|]/g, ' ').trim()}]]`);
    }
    const title = collapseWhitespace(question).replace(/[?!.]+$/, '').slice(0, 80) || 'Chat answer';
    const frontmatter = stringify({ tags: ['chat-answer'], question: collapseWhitespace(question), saved: new Date(this.now()).toISOString() }).trim();
    const sources = [...new Set([...links.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l))];
    const body = citationsToWikilinks(message.content, links).trim();
    const content = `---\n${frontmatter}\n---\n# ${title}\n\n${body}\n${sources.length ? `\n## Sources\n\n${sources.map((l) => `- ${l}`).join('\n')}\n` : ''}`;
    return { title, content };
  }

  private async rewrite(history: MessageDto[], question: string, llm: LlmClient, signal: AbortSignal): Promise<string> {
    if (!this.deps.queryRewrite() || !history.some((m) => m.role === 'user')) return question;
    const turns: ChatTurn[] = history.map((m) => ({ role: m.role, content: m.content }));
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    try {
      return sanitizeRewrite(await collect(llm.stream({ messages: buildRewriteMessages(turns, question), signal: timeout, temperature: 0 }), 600), question);
    } catch (err) {
      this.deps.logger.warn('Query rewrite failed; using the original question', { error: errorMessage(err) });
      return question;
    }
  }

  private async generate(p: { streamId: string; conversation: ConversationDto; history: MessageDto[]; question: string; strict: boolean; assistantId: string; signal: AbortSignal }): Promise<void> {
    const llm = this.deps.llm();
    let content = '';
    let trace: RetrievalTrace | null = null;
    try {
      const t0 = performance.now();
      const searchQuery = await this.rewrite(p.history, p.question, llm, p.signal);
      // Retrieve a wider pool, then cap chunks per document so one long file cannot crowd out others.
      const topK = this.deps.topK();
      const res = await this.deps.search.search({ query: searchQuery, mode: 'hybrid', filters: scopeToFilters(p.conversation.scope), limit: Math.min(100, topK * 4) });
      const results = diversifyByDocument(res.results, topK, this.deps.maxChunksPerDoc());
      const contexts: ContextChunk[] = results.map((r, i) => ({ index: i + 1, chunkId: r.chunkId, docId: r.docId, title: r.title, headingPath: r.headingPath, pageStart: r.pageStart, text: r.text }));
      trace = {
        question: p.question,
        searchQuery,
        rewritten: searchQuery !== p.question,
        ftsQuery: res.ftsQuery,
        chunks: results.map((r, i) => ({ index: i + 1, chunkId: r.chunkId, docId: r.docId, title: r.title, headingPath: r.headingPath, lexicalRank: r.lexicalRank, vectorRank: r.vectorRank, rrfScore: r.rrfScore, vectorScore: r.vectorScore })),
        strict: p.strict,
        llm: llm.label,
        embedding: this.deps.embeddingLabel(),
        invalidCitations: [],
        retrievalMs: Math.round(performance.now() - t0),
        generationMs: 0,
        vectorError: res.vectorError,
        scope: p.conversation.scope,
      };
      this.deps.events.emit('chat.stream', { type: 'trace', streamId: p.streamId, messageId: p.assistantId, trace });

      const t1 = performance.now();
      if (contexts.length === 0 && p.strict) {
        content = INSUFFICIENT_EVIDENCE;
        this.deps.events.emit('chat.stream', { type: 'token', streamId: p.streamId, messageId: p.assistantId, token: content });
      } else {
        const turns: ChatTurn[] = p.history.map((m) => ({ role: m.role, content: m.content }));
        for await (const token of llm.stream({ messages: buildRagMessages({ history: turns, question: p.question, contexts, strict: p.strict }), signal: p.signal })) {
          content += token;
          this.deps.events.emit('chat.stream', { type: 'token', streamId: p.streamId, messageId: p.assistantId, token });
          if (p.signal.aborted) break;
        }
      }
      trace.generationMs = Math.round(performance.now() - t1);
      const { content: cleaned, used, invalid } = extractCitations(content, contexts.length);
      trace.invalidCitations = invalid;
      const citations: Citation[] = used.map((n) => {
        const c = contexts[n - 1] as ContextChunk;
        const r = results[n - 1];
        return { index: n, chunkId: c.chunkId, docId: c.docId, title: c.title, headingPath: c.headingPath, pageStart: c.pageStart, lineStart: r?.lineStart ?? null, snippet: collapseWhitespace(c.text).slice(0, 280) };
      });
      const status: MessageDto['status'] = p.signal.aborted ? 'stopped' : 'complete';
      this.deps.repo.finishMessage(p.assistantId, { content: cleaned, status, citations, trace });
      this.deps.events.emit('chat.stream', { type: 'done', streamId: p.streamId, messageId: p.assistantId, message: this.deps.repo.getMessage(p.assistantId) as MessageDto });
    } catch (err) {
      const aborted = p.signal.aborted;
      const message = errorMessage(err);
      if (!aborted) this.deps.logger.warn('Chat generation failed', { error: message });
      this.deps.repo.finishMessage(p.assistantId, { content: aborted ? content : `${content}${content ? '\n\n' : ''}⚠️ ${message}`, status: aborted ? 'stopped' : 'error', citations: [], trace });
      const saved = this.deps.repo.getMessage(p.assistantId);
      if (aborted) this.deps.events.emit('chat.stream', { type: 'done', streamId: p.streamId, messageId: p.assistantId, message: saved as MessageDto });
      else this.deps.events.emit('chat.stream', { type: 'error', streamId: p.streamId, messageId: p.assistantId, error: message, message: saved });
    }
  }
}
