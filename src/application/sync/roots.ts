import { stat } from 'node:fs/promises';
import path from 'node:path';
import { CortexError } from '../../domain/errors';
import type { Root, RootKind } from '../../domain/types';
import type { FileWatcher, Logger, WatchEvent } from '../../ports';
import { scanFiles } from '../../adapters/fs/scanner';
import type { Store } from '../../adapters/sqlite/store';
import type { RootDto } from '../../shared/schemas';
import type { EventBus } from '../events';
import { rootIdForPath } from '../ids';
import type { JobQueue } from '../ingest/jobQueue';
import type { IndexWriter } from '../ingest/indexWriter';
import { canonicalize, isPathInside } from '../security/pathGuard';

export interface RootsDeps {
  store: Store;
  queue: JobQueue;
  writer: IndexWriter;
  watcher: FileWatcher | null;
  supports: (ext: string) => boolean;
  events: EventBus;
  logger: Logger;
  now?: () => number;
  platform?: NodeJS.Platform;
}

/** Watched folders: registration, reconciliation of disk vs. index, and watcher events. */
export class RootsService {
  private readonly now: () => number;
  private readonly platform: NodeJS.Platform;

  constructor(private readonly deps: RootsDeps) {
    this.now = deps.now ?? Date.now;
    this.platform = deps.platform ?? process.platform;
  }

  list(): RootDto[] {
    return this.deps.store.listRoots();
  }

  all(): Root[] {
    return this.deps.store.listRoots();
  }

  async add(rawPath: string, kind: RootKind = 'user', label?: string): Promise<Root> {
    const canonical = canonicalize(rawPath);
    let st;
    try {
      st = await stat(canonical);
    } catch {
      throw new CortexError('NOT_FOUND', `Folder not found: ${rawPath}`);
    }
    if (!st.isDirectory()) throw new CortexError('VALIDATION', 'Please choose a folder, not a file.');
    const existing = this.deps.store.getRootByPath(canonical);
    if (existing) return existing;
    for (const r of this.deps.store.listRoots()) {
      if (isPathInside(r.path, canonical, this.platform) || isPathInside(canonical, r.path, this.platform)) {
        throw new CortexError('CONFLICT', `"${canonical}" overlaps with the already watched folder "${r.path}".`);
      }
    }
    const root: Root = { id: rootIdForPath(canonical, this.platform), path: canonical, label: label ?? path.basename(canonical) ?? canonical, kind, addedAt: this.now() };
    this.deps.store.insertRoot(root);
    await this.activate(root);
    return root;
  }

  async remove(id: string): Promise<void> {
    const root = this.deps.store.getRoot(id);
    if (!root) throw new CortexError('NOT_FOUND', 'Folder is not registered');
    await this.deps.watcher?.unwatch(id);
    const { docIds, chunkIds } = this.deps.store.deleteRoot(id);
    this.deps.writer.forget(chunkIds, docIds);
    this.deps.events.emit('docs.changed', { docIds: [], removed: docIds });
  }

  /** Starts watching and reconciles; reconciliation runs in the background. */
  async activate(root: Root): Promise<void> {
    if (this.deps.watcher) {
      try {
        await this.deps.watcher.watch(root.id, root.path);
      } catch (err) {
        this.deps.logger.warn('Could not watch folder', { root: root.path, error: err instanceof Error ? err.message : String(err) });
      }
    }
    await this.reconcile(root);
  }

  async startAll(): Promise<void> {
    for (const root of this.deps.store.listRoots()) await this.activate(root);
  }

  /** Enqueues new/changed files and removals for files that disappeared while Cortex was closed. */
  async reconcile(root: Root): Promise<{ queued: number; removed: number }> {
    const onDisk = await scanFiles(root.path, this.deps.supports);
    const known = new Map(this.deps.store.docsForRoot(root.id).map((d) => [d.path, d]));
    let queued = 0;
    for (const f of onDisk) {
      const doc = known.get(f.path);
      known.delete(f.path);
      if (!doc || doc.size !== f.size || doc.mtimeMs !== f.mtimeMs) {
        this.deps.queue.enqueue('index', f.path, root.id);
        queued++;
      }
    }
    for (const missing of known.values()) this.deps.queue.enqueue('remove', missing.path, root.id);
    return { queued, removed: known.size };
  }

  /** Re-indexes every document of every root (embedding/chunking change, or manual rebuild). */
  async rebuildAll(): Promise<number> {
    let n = 0;
    for (const root of this.deps.store.listRoots()) {
      const files = await scanFiles(root.path, this.deps.supports);
      for (const f of files) {
        this.deps.queue.enqueue('index', f.path, root.id, true);
        n++;
      }
      const onDisk = new Set(files.map((f) => f.path));
      for (const d of this.deps.store.docsForRoot(root.id)) if (!onDisk.has(d.path)) this.deps.queue.enqueue('remove', d.path, root.id);
    }
    return n;
  }

  handleWatchEvent(e: WatchEvent): void {
    const root = this.deps.store.getRoot(e.rootId);
    if (!root) return;
    const canonical = path.resolve(e.path);
    if (!isPathInside(root.path, canonical, this.platform)) return;
    switch (e.kind) {
      case 'add':
      case 'change':
        this.deps.queue.enqueue('index', canonical, root.id);
        break;
      case 'unlink':
      case 'unlinkDir':
        this.deps.queue.enqueue('remove', canonical, root.id);
        break;
    }
  }
}
