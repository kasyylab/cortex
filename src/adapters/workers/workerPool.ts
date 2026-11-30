import { Worker, type WorkerOptions } from 'node:worker_threads';
import { CortexError, type CortexErrorCode } from '../../domain/errors';
import type { IngestProcessor, IngestRequest, IngestResult, Logger } from '../../ports';

export interface WorkerRequestMessage {
  id: number;
  request: IngestRequest;
}

export type WorkerResponseMessage = { id: number; ok: true; result: IngestResult } | { id: number; ok: false; error: { code: string | null; message: string } };

interface Task {
  id: number;
  request: IngestRequest;
  resolve: (r: IngestResult) => void;
  reject: (e: Error) => void;
}

interface Slot {
  worker: Worker;
  task: Task | null;
}

/**
 * worker_threads pool for parse → chunk → embed. The size is read on every scheduling decision, so
 * changing `queue.concurrency` in Settings grows the pool immediately and shrinks it as workers go
 * idle. A crashed worker fails its in-flight task (the job queue retries it) and is replaced.
 */
export class WorkerPoolProcessor implements IngestProcessor {
  private readonly slots: Slot[] = [];
  private readonly queue: Task[] = [];
  private nextId = 1;
  private closed = false;

  constructor(
    private readonly workerUrl: string | URL,
    size: number | (() => number),
    private readonly logger: Logger,
    private readonly workerOptions: WorkerOptions = {},
  ) {
    this.size = typeof size === 'function' ? size : () => size;
  }

  private readonly size: () => number;

  private maxSize(): number {
    const n = Math.floor(this.size());
    return Number.isFinite(n) && n >= 1 ? n : 1;
  }

  /** Live worker threads (busy or idle). */
  get workerCount(): number {
    return this.slots.length;
  }

  /** Tasks currently running in a worker. */
  get activeTasks(): number {
    return this.slots.filter((s) => s.task !== null).length;
  }

  process(request: IngestRequest): Promise<IngestResult> {
    if (this.closed) return Promise.reject(new CortexError('INTERNAL', 'Worker pool is closed'));
    return new Promise<IngestResult>((resolve, reject) => {
      this.queue.push({ id: this.nextId++, request, resolve, reject });
      this.pump();
    });
  }

  private spawn(): Slot {
    const worker = new Worker(this.workerUrl, this.workerOptions);
    const slot: Slot = { worker, task: null };
    worker.on('message', (msg: WorkerResponseMessage) => {
      const task = slot.task;
      if (!task || task.id !== msg.id) return;
      slot.task = null;
      if (msg.ok) task.resolve(msg.result);
      else task.reject(msg.error.code ? new CortexError(msg.error.code as CortexErrorCode, msg.error.message) : new Error(msg.error.message));
      this.pump();
    });
    const onDeath = (reason: string): void => {
      const idx = this.slots.indexOf(slot);
      if (idx >= 0) this.slots.splice(idx, 1);
      if (slot.task) {
        slot.task.reject(new CortexError('INTERNAL', `Ingest worker crashed: ${reason}`));
        slot.task = null;
      }
      if (!this.closed) {
        this.logger.warn('Ingest worker exited; replacing', { reason });
        this.pump();
      }
    };
    worker.on('error', (err: Error) => onDeath(err.message));
    worker.on('exit', (code) => {
      if (this.slots.includes(slot)) onDeath(`exit code ${code}`);
    });
    this.slots.push(slot);
    return slot;
  }

  private pump(): void {
    const max = this.maxSize();
    // Shrink: terminate idle workers above the current limit.
    for (const idle of this.slots.filter((s) => s.task === null)) {
      if (this.slots.length <= max) break;
      this.slots.splice(this.slots.indexOf(idle), 1);
      void idle.worker.terminate();
    }
    while (this.queue.length > 0) {
      if (this.activeTasks >= max) return;
      let slot = this.slots.find((s) => s.task === null);
      if (!slot && this.slots.length < max) slot = this.spawn();
      if (!slot) return;
      const task = this.queue.shift() as Task;
      slot.task = task;
      const message: WorkerRequestMessage = { id: task.id, request: task.request };
      slot.worker.postMessage(message);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const t of this.queue.splice(0)) t.reject(new CortexError('ABORTED', 'Worker pool closed'));
    const slots = this.slots.splice(0);
    for (const s of slots) if (s.task) s.task.reject(new CortexError('ABORTED', 'Worker pool closed'));
    await Promise.all(slots.map((s) => s.worker.terminate()));
  }
}
