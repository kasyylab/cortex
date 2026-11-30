import { watch, type FSWatcher } from 'chokidar';
import path from 'node:path';
import type { FileWatcher, Logger, WatchEvent } from '../../ports';
import { isIgnoredPath } from '../fs/scanner';

/**
 * chokidar-backed watcher. Events are debounced per path (last event wins) and only emitted for
 * supported extensions (directory removals are always emitted).
 */
export class ChokidarWatcher implements FileWatcher {
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly pending = new Map<string, { event: WatchEvent; timer: NodeJS.Timeout }>();

  constructor(
    private readonly onEvent: (e: WatchEvent) => void,
    private readonly supports: (ext: string) => boolean,
    private readonly logger: Logger,
    private readonly debounceMs = 300,
    private readonly usePolling = false,
  ) {}

  get activeRoots(): number {
    return this.watchers.size;
  }

  async watch(rootId: string, root: string): Promise<void> {
    await this.unwatch(rootId);
    const w = watch(root, {
      ignoreInitial: true,
      followSymlinks: false,
      persistent: true,
      usePolling: this.usePolling,
      interval: 200,
      awaitWriteFinish: { stabilityThreshold: 250, pollInterval: 50 },
      ignored: (p: string) => isIgnoredPath(root, p),
    });
    const emit = (kind: WatchEvent['kind'], p: string): void => {
      if (kind !== 'unlinkDir' && !this.supports(path.extname(p).toLowerCase())) return;
      this.debounce({ kind, path: p, rootId });
    };
    w.on('add', (p) => emit('add', p));
    w.on('change', (p) => emit('change', p));
    w.on('unlink', (p) => emit('unlink', p));
    w.on('unlinkDir', (p) => emit('unlinkDir', p));
    w.on('error', (err) => this.logger.warn('Watcher error', { root, error: err instanceof Error ? err.message : String(err) }));
    await new Promise<void>((resolve) => w.once('ready', () => resolve()));
    this.watchers.set(rootId, w);
  }

  private debounce(event: WatchEvent): void {
    const prev = this.pending.get(event.path);
    if (prev) clearTimeout(prev.timer);
    const timer = setTimeout(() => {
      this.pending.delete(event.path);
      this.onEvent(event);
    }, this.debounceMs);
    this.pending.set(event.path, { event, timer });
  }

  async unwatch(rootId: string): Promise<void> {
    const w = this.watchers.get(rootId);
    if (!w) return;
    this.watchers.delete(rootId);
    for (const [p, { event, timer }] of this.pending) {
      if (event.rootId === rootId) {
        clearTimeout(timer);
        this.pending.delete(p);
      }
    }
    await w.close();
  }

  async close(): Promise<void> {
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    const all = [...this.watchers.values()];
    this.watchers.clear();
    await Promise.all(all.map((w) => w.close()));
  }
}
