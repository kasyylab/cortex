import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { defaultParsers } from '../adapters/parsers/registry';
import { createEmbedder, createLlm } from '../adapters/providers/factory';
import { detectOllama } from '../adapters/providers/ollama';
import { ChatRepo } from '../adapters/sqlite/chatRepo';
import { errorMessage } from '../domain/errors';
import type { JobRecord } from '../adapters/sqlite/jobsRepo';
import type { DocSummary, IndexStatus, JobDto, OllamaDetection, ProviderTestResult, PublicSettings, SettingsPatch } from '../shared/schemas';
import type { SafeFetchOptions } from '../adapters/web/safeFetch';
import { ChatService } from './chat/chatService';
import { DocumentsService } from './documents/documentsService';
import { GraphService } from './graph/graphService';
import { Database } from '../adapters/sqlite/database';
import { JobsRepo } from '../adapters/sqlite/jobsRepo';
import { Store } from '../adapters/sqlite/store';
import type { Embedder, FileWatcher, IngestProcessor, LlmClient, Logger, SecretStore, WatchEvent } from '../ports';
import { EvalService } from './eval/evalService';
import { EventBus } from './events';
import { SearchService } from './search/searchService';
import { IndexWriter } from './ingest/indexWriter';
import { JobQueue, type QueueConfig } from './ingest/jobQueue';
import { InlineIngestProcessor } from './ingest/processors';
import { VectorStore } from './index/vectorStore';
import { consoleLogger } from './logger';
import { PathGuard } from './security/pathGuard';
import { SettingsService } from './settings';
import { RootsService } from './sync/roots';

export interface CortexOptions {
  /** Directory for the database, logs, and Inbox (Electron userData in the app). */
  dataDir: string;
  secretStore: SecretStore;
  secretBackend?: string;
  processor?: IngestProcessor;
  logger?: Logger;
  /** Creates the file watcher; omit (null) to disable watching (CLI). */
  watcherFactory?: ((onEvent: (e: WatchEvent) => void, supports: (ext: string) => boolean) => FileWatcher) | null;
  queue?: Partial<Pick<QueueConfig, 'backoffBaseMs' | 'backoffMaxMs'>>;
  mockTokenDelayMs?: number;
  /** Overrides for the web clipper's SSRF-safe fetch (tests point it at a local server). */
  fetchOptions?: SafeFetchOptions;
  /** OS Recycle Bin (Electron shell.trashItem); without it, trashed files go to `<dataDir>/Trash`. */
  trashItem?: (filePath: string) => Promise<void>;
  now?: () => number;
}

/**
 * Composition root: wires storage, indexing, search, chat, and graph services. Used by the
 * Electron main process, the eval CLI, and integration tests.
 */
export class Cortex {
  readonly events = new EventBus();
  readonly db: Database;
  readonly store: Store;
  readonly jobs: JobsRepo;
  readonly vectors: VectorStore;
  /** Document-level embeddings, held in memory for related notes and the graph. */
  readonly docVectors: VectorStore;
  readonly settings: SettingsService;
  readonly guard: PathGuard;
  readonly writer: IndexWriter;
  readonly queue: JobQueue;
  readonly roots: RootsService;
  readonly watcher: FileWatcher | null;
  readonly logger: Logger;
  readonly inboxDir: string;
  private readonly processor: IngestProcessor;
  private closed = false;

  private constructor(readonly options: CortexOptions) {
    mkdirSync(options.dataDir, { recursive: true });
    this.logger = options.logger ?? consoleLogger;
    this.db = Database.open(path.join(options.dataDir, 'cortex.db'));
    this.store = new Store(this.db);
    this.jobs = new JobsRepo(this.db);
    this.vectors = new VectorStore(() => this.store.iterateChunkVectors());
    this.docVectors = new VectorStore(() => this.store.iterateDocVectors());
    this.settings = new SettingsService(this.store, options.secretStore, options.secretBackend);
    this.guard = new PathGuard(() => this.store.listRoots());
    this.processor = options.processor ?? new InlineIngestProcessor();
    this.writer = new IndexWriter(this.store, this.vectors, this.docVectors, this.events, () => this.embeddingSignature(), options.now);
    const supports = (ext: string): boolean => defaultParsers.supports(ext);
    this.queue = new JobQueue({
      repo: this.jobs,
      store: this.store,
      processor: this.processor,
      writer: this.writer,
      events: this.events,
      logger: this.logger,
      now: options.now,
      config: () => ({ ...this.settings.get().queue, backoffBaseMs: options.queue?.backoffBaseMs ?? 2000, backoffMaxMs: options.queue?.backoffMaxMs ?? 5 * 60_000 }),
      buildRequest: (job, knownHash) => ({
        path: job.path,
        rootPath: this.store.getRoot(job.rootId)?.path ?? path.dirname(job.path),
        knownHash,
        force: job.force,
        chunking: this.settings.get().chunking,
        embedding: this.settings.embeddingConfig(),
      }),
    });
    this.watcher = options.watcherFactory ? options.watcherFactory((e) => this.roots.handleWatchEvent(e), supports) : null;
    this.roots = new RootsService({ store: this.store, queue: this.queue, writer: this.writer, watcher: this.watcher, supports, events: this.events, logger: this.logger, now: options.now });
    this.inboxDir = path.join(options.dataDir, 'Inbox');
    this.search = new SearchService({
      store: this.store,
      vectors: this.vectors,
      embedder: () => this.embedder(),
      weights: () => this.settings.get().rrf,
      candidatePool: () => this.settings.get().search.candidatePool,
      logger: this.logger,
    });
    this.evals = new EvalService(this.search, this.store, () => this.embeddingSignature());
    this.chat = new ChatService({
      repo: new ChatRepo(this.db),
      store: this.store,
      search: this.search,
      events: this.events,
      logger: this.logger,
      llm: () => this.llm(),
      embeddingLabel: () => this.embeddingSignature(),
      topK: () => this.settings.get().search.chatTopK,
      maxChunksPerDoc: () => this.settings.get().chat.maxChunksPerDoc,
      queryRewrite: () => this.settings.get().chat.queryRewrite,
      now: options.now,
    });
    this.graph = new GraphService(this.store, this.docVectors, () => this.settings.get().graph);
    this.docs = new DocumentsService({
      store: this.store,
      guard: this.guard,
      roots: this.roots,
      writer: this.writer,
      processor: this.processor,
      parsers: defaultParsers,
      events: this.events,
      buildRequest: (filePath, root, force) => ({
        path: filePath,
        rootPath: root.path,
        knownHash: null,
        force,
        chunking: this.settings.get().chunking,
        embedding: this.settings.embeddingConfig(),
      }),
      inboxDir: this.inboxDir,
      dataDir: options.dataDir,
      fetchOptions: options.fetchOptions,
      trashItem: options.trashItem,
      now: options.now,
    });
  }

  readonly docs: DocumentsService;

  readonly chat: ChatService;
  readonly graph: GraphService;

  readonly search: SearchService;
  readonly evals: EvalService;
  private cachedEmbedder: Embedder | null = null;

  /** Query-time embedder for the current settings (cached until the configuration changes). */
  embedder(): Embedder {
    const config = this.settings.embeddingConfig();
    const key = JSON.stringify(config);
    if (!this.cachedEmbedder || this.cachedEmbedderKey !== key) {
      this.cachedEmbedder = createEmbedder(config);
      this.cachedEmbedderKey = key;
    }
    return this.cachedEmbedder;
  }

  private cachedEmbedderKey = '';

  /** Opens the database, loads vectors, recovers the queue, and starts watching all roots. */
  static async open(options: CortexOptions): Promise<Cortex> {
    const cortex = new Cortex(options);
    await cortex.init();
    return cortex;
  }

  private async init(): Promise<void> {
    await this.settings.init();
    const signature = this.embeddingSignature();
    const stored = this.store.getMeta('embedding_signature');
    this.vectors.load();
    this.docVectors.load();
    this.queue.start();
    mkdirSync(this.inboxDir, { recursive: true });
    if (!this.store.listRoots().some((r) => r.kind === 'inbox')) await this.roots.add(this.inboxDir, 'inbox', 'Inbox');
    await this.roots.startAll();
    if (stored === null) this.store.setMeta('embedding_signature', signature);
    else if (stored !== signature) await this.resetEmbeddings();
  }

  embeddingSignature(): string {
    return this.embedder().signature;
  }

  /** Clears vectors and re-indexes everything (embedding model or chunking changed). */
  async resetEmbeddings(): Promise<number> {
    this.store.clearVectors();
    this.vectors.clear();
    this.docVectors.clear();
    this.store.setMeta('embedding_signature', this.embeddingSignature());
    return this.roots.rebuildAll();
  }

  indexStatus(): IndexStatus {
    const toDto = (j: JobRecord): JobDto => ({
      id: j.id,
      kind: j.kind,
      path: j.path,
      rootId: j.rootId,
      status: j.status,
      attempts: j.attempts,
      maxAttempts: j.maxAttempts,
      nextRunAt: j.nextRunAt,
      lastError: j.lastError,
      updatedAt: j.updatedAt,
    });
    const m = this.store.metrics();
    return {
      paused: this.queue.paused,
      counts: this.jobs.counts(),
      running: this.jobs.list('running', 50).map(toDto),
      failed: this.jobs.list('failed', 500).map(toDto),
      recent: this.jobs.recent(30).map(toDto),
      metrics: {
        ...m,
        vectors: this.vectors.size,
        vectorDimensions: this.vectors.dimensions,
        mismatchedVectors: this.vectors.mismatched,
        embeddingSignature: this.store.getMeta('embedding_signature'),
      },
      watcher: { roots: this.store.listRoots().length, active: this.watcher !== null },
    };
  }

  /** Saves an assistant answer as a Markdown note in the Inbox, with citations as [[wikilinks]]. */
  async saveAnswerAsNote(messageId: string): Promise<DocSummary> {
    const note = this.chat.answerAsNote(messageId);
    return this.docs.create({ title: note.title, content: note.content });
  }

  /** Re-indexes every file (force), keeping the current embedding configuration. */
  async rebuild(): Promise<number> {
    return this.roots.rebuildAll();
  }

  /** Applies a settings patch; embedding/chunking changes trigger a full re-index. */
  async updateSettings(patch: SettingsPatch): Promise<PublicSettings> {
    const change = await this.settings.update(patch);
    if (change.rebuildRequired) await this.resetEmbeddings();
    const pub = this.settings.toPublic();
    this.events.emit('settings.changed', pub);
    return pub;
  }

  llm(): LlmClient {
    return createLlm(this.settings.llmConfig(this.options.mockTokenDelayMs));
  }

  /** Connection test: embeds a probe text or streams a tiny completion. */
  async testProvider(target: 'embedding' | 'llm'): Promise<ProviderTestResult> {
    const started = performance.now();
    const elapsed = (): number => Math.round(performance.now() - started);
    try {
      if (target === 'embedding') {
        const embedder = createEmbedder(this.settings.embeddingConfig());
        const [v] = await embedder.embed(['Cortex connection test'], AbortSignal.timeout(30_000));
        return { ok: true, message: `${embedder.signature} returned a ${v?.length ?? 0}-dimensional vector`, latencyMs: elapsed() };
      }
      const llm = this.llm();
      let reply = '';
      for await (const t of llm.stream({ messages: [{ role: 'system', content: 'Reply with the single word OK.' }, { role: 'user', content: 'Connection test' }], signal: AbortSignal.timeout(30_000), temperature: 0 })) {
        reply += t;
        if (reply.length > 200) break;
      }
      return { ok: true, message: `${llm.label} replied: ${reply.trim().slice(0, 120) || '(empty reply)'}`, latencyMs: elapsed() };
    } catch (err) {
      return { ok: false, message: errorMessage(err), latencyMs: elapsed() };
    }
  }

  async detectOllama(baseUrl?: string): Promise<OllamaDetection> {
    const url = baseUrl ?? this.settings.get().llm.ollamaBaseUrl;
    const r = await detectOllama(url);
    return { ...r, baseUrl: url };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.chat.shutdown();
    await this.watcher?.close();
    await this.queue.stop();
    await this.processor.close();
    this.db.close();
  }
}
