import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { defaultParsers } from '../adapters/parsers/registry';
import { createEmbedder } from '../adapters/providers/factory';
import { Database } from '../adapters/sqlite/database';
import { JobsRepo } from '../adapters/sqlite/jobsRepo';
import { Store } from '../adapters/sqlite/store';
import type { Embedder, FileWatcher, IngestProcessor, Logger, SecretStore, WatchEvent } from '../ports';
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
    this.vectors = new VectorStore(this.store);
    this.settings = new SettingsService(this.store, options.secretStore, options.secretBackend);
    this.guard = new PathGuard(() => this.store.listRoots());
    this.processor = options.processor ?? new InlineIngestProcessor();
    this.writer = new IndexWriter(this.store, this.vectors, this.events, () => this.embeddingSignature(), options.now);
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
  }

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
    const signature = this.embeddingSignature();
    const stored = this.store.getMeta('embedding_signature');
    this.vectors.load();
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
    this.store.setMeta('embedding_signature', this.embeddingSignature());
    return this.roots.rebuildAll();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.watcher?.close();
    await this.queue.stop();
    await this.processor.close();
    this.db.close();
  }
}
