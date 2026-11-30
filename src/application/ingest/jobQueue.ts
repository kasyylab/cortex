import { isCortexError, errorMessage, type CortexErrorCode } from '../../domain/errors';
import type { IngestProcessor, IngestRequest, Logger } from '../../ports';
import type { JobKind, JobRecord, JobsRepo } from '../../adapters/sqlite/jobsRepo';
import type { Store } from '../../adapters/sqlite/store';
import type { IndexProgress } from '../../shared/schemas';
import type { EventBus } from '../events';
import type { IndexWriter } from './indexWriter';

export interface QueueConfig {
  concurrency: number;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
}

export interface JobQueueDeps {
  repo: JobsRepo;
  store: Store;
  processor: IngestProcessor;
  writer: IndexWriter;
  events: EventBus;
  logger: Logger;
  config: () => QueueConfig;
  buildRequest: (job: JobRecord, knownHash: string | null) => IngestRequest;
  now?: () => number;
}

/** Errors that will fail identically on every retry. */
const PERMANENT: ReadonlySet<CortexErrorCode> = new Set(['UNSUPPORTED_TYPE', 'PDF_ENCRYPTED', 'PDF_INVALID', 'PDF_NO_TEXT', 'PARSE_FAILED', 'PATH_OUTSIDE_ROOT', 'VALIDATION']);

export function backoffDelay(attempt: number, cfg: Pick<QueueConfig, 'backoffBaseMs' | 'backoffMaxMs'>): number {
  return Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * 2 ** Math.max(0, attempt - 1));
}

/**
 * Persistent, crash-safe job queue with bounded concurrency, per-path serialization, exponential
 * backoff, pause/resume, and live progress events.
 */
export class JobQueue {
  private readonly running = new Map<number, Promise<void>>();
  private readonly runningPaths = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private scheduled = false;
  private stopped = true;
  private pausedFlag = false;
  private idleWaiters: (() => void)[] = [];
  private progressTimer: NodeJS.Timeout | null = null;
  private lastEvent: IndexProgress['lastEvent'] = null;
  private readonly now: () => number;

  constructor(private readonly deps: JobQueueDeps) {
    this.now = deps.now ?? Date.now;
  }

  get paused(): boolean {
    return this.pausedFlag;
  }

  /** Recovers jobs interrupted by a crash and starts processing. */
  start(): number {
    const recovered = this.deps.repo.recoverInterrupted(this.now());
    this.deps.repo.purgeCompleted(this.now() - 24 * 3600_000, 500);
    if (recovered > 0) this.deps.logger.info('Recovered interrupted jobs', { recovered });
    this.stopped = false;
    this.schedule();
    return recovered;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await Promise.allSettled([...this.running.values()]);
    if (this.progressTimer) clearTimeout(this.progressTimer);
    this.progressTimer = null;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const w of waiters) w();
  }

  enqueue(kind: JobKind, path: string, rootId: string, force = false): number {
    const id = this.deps.repo.enqueue({ kind, path, rootId, force, maxAttempts: this.deps.config().maxAttempts, now: this.now() });
    this.schedule();
    this.emitProgress();
    return id;
  }

  pause(): void {
    this.pausedFlag = true;
    this.emitProgress(true);
  }

  resume(): void {
    this.pausedFlag = false;
    this.schedule();
    this.emitProgress(true);
  }

  retryFailed(jobId?: number): number {
    const n = this.deps.repo.retryFailed(jobId, this.now());
    this.schedule();
    this.emitProgress(true);
    return n;
  }

  /** Resolves when nothing is running and no job is due (delayed retries are not waited for). */
  whenIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private isIdle(): boolean {
    if (this.running.size > 0) return false;
    if (this.pausedFlag || this.stopped) return true;
    const next = this.deps.repo.nextDueAt();
    return next === null || next > this.now();
  }

  private notifyIdle(): void {
    if (!this.isIdle()) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const w of waiters) w();
  }

  private schedule(): void {
    if (this.scheduled || this.stopped) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      this.tick();
    });
  }

  private tick(): void {
    if (this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.pausedFlag) {
      const free = Math.max(0, this.deps.config().concurrency - this.running.size);
      if (free > 0) {
        for (const job of this.deps.repo.due(this.now(), free, this.runningPaths)) {
          if (!this.deps.repo.claim(job.id, this.now())) continue;
          this.runningPaths.add(job.path);
          const p = this.execute({ ...job, attempts: job.attempts + 1, status: 'running' }).finally(() => {
            this.running.delete(job.id);
            this.runningPaths.delete(job.path);
            this.emitProgress();
            this.schedule();
            this.notifyIdle();
          });
          this.running.set(job.id, p);
        }
      }
      const next = this.deps.repo.nextDueAt();
      if (next !== null && this.running.size < this.deps.config().concurrency) {
        const delay = Math.max(10, next - this.now());
        this.timer = setTimeout(() => this.tick(), Math.min(delay, 60_000));
        this.timer.unref?.();
      }
    }
    this.notifyIdle();
  }

  private async execute(job: JobRecord): Promise<void> {
    this.lastEvent = { kind: 'started', path: job.path, error: null };
    this.emitProgress();
    try {
      if (job.kind === 'remove') {
        if (!this.deps.writer.removePath(job.path)) this.deps.writer.removeDirectory(job.path);
        this.deps.repo.complete(job.id, this.now());
        this.lastEvent = { kind: 'completed', path: job.path, error: null };
        return;
      }
      const root = this.deps.store.getRoot(job.rootId);
      if (!root) {
        this.deps.repo.complete(job.id, this.now());
        return;
      }
      const known = job.force ? null : (this.deps.store.getDocByPath(job.path)?.contentHash ?? null);
      const result = await this.deps.processor.process(this.deps.buildRequest(job, known));
      // Root may have been removed while the worker was busy.
      if (!this.deps.store.getRoot(job.rootId)) {
        this.deps.repo.complete(job.id, this.now());
        return;
      }
      const outcome = this.deps.writer.apply(result, root);
      this.deps.repo.complete(job.id, this.now());
      this.lastEvent = { kind: outcome === 'unchanged' ? 'skipped' : 'completed', path: job.path, error: null };
    } catch (err) {
      const message = errorMessage(err);
      const permanent = isCortexError(err) && PERMANENT.has(err.code);
      const exhausted = job.attempts >= job.maxAttempts;
      const nextRunAt = permanent || exhausted ? null : this.now() + backoffDelay(job.attempts, this.deps.config());
      this.deps.repo.fail(job.id, message, nextRunAt, this.now());
      this.lastEvent = { kind: nextRunAt === null ? 'failed' : 'retry', path: job.path, error: message };
      this.deps.logger.warn(nextRunAt === null ? 'Job failed' : 'Job will retry', { path: job.path, attempt: job.attempts, error: message });
      this.emitProgress(true);
    }
  }

  progress(): IndexProgress {
    return { counts: this.deps.repo.counts(), paused: this.pausedFlag, lastEvent: this.lastEvent };
  }

  /** Throttled (100 ms, trailing) progress events; `immediate` bypasses the throttle. */
  private emitProgress(immediate = false): void {
    if (this.stopped) return;
    if (immediate) {
      if (this.progressTimer) clearTimeout(this.progressTimer);
      this.progressTimer = null;
      this.deps.events.emit('index.progress', this.progress());
      return;
    }
    if (this.progressTimer) return;
    this.progressTimer = setTimeout(() => {
      this.progressTimer = null;
      this.deps.events.emit('index.progress', this.progress());
    }, 100);
    this.progressTimer.unref?.();
  }
}
