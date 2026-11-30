import { VectorIndex, type ScoredId } from '../../domain/search/vector';

export type VectorSource = () => Iterable<{ id: string; vector: Float32Array }>;

/**
 * In-memory vector index backed by SQLite BLOBs. `load()` reads every persisted vector once (at
 * startup); afterwards the index is maintained incrementally by the IndexWriter, so queries never
 * touch the database. Used for chunk vectors (search) and document vectors (related notes, graph).
 * The dimension is fixed by the first vector; vectors of a different length are counted as
 * mismatched and ignored.
 */
export class VectorStore {
  private index: VectorIndex | null = null;
  mismatched = 0;

  constructor(private readonly source: VectorSource) {}

  get dimensions(): number | null {
    return this.index?.dimensions ?? null;
  }

  get size(): number {
    return this.index?.size ?? 0;
  }

  load(): void {
    this.index = null;
    this.mismatched = 0;
    for (const { id, vector } of this.source()) this.upsert(id, vector);
  }

  upsert(id: string, vector: Float32Array): void {
    if (vector.length === 0) return;
    this.index ??= new VectorIndex(vector.length, 4096);
    if (!this.index.upsert(id, vector)) this.mismatched++;
  }

  remove(ids: readonly string[]): void {
    if (!this.index) return;
    for (const id of ids) this.index.remove(id);
  }

  has(id: string): boolean {
    return this.index?.has(id) ?? false;
  }

  /** Copy of the stored unit vector, or null. */
  get(id: string): Float32Array | null {
    return this.index?.get(id) ?? null;
  }

  clear(): void {
    this.index = null;
    this.mismatched = 0;
  }

  search(query: Float32Array, k: number, allowed: ReadonlySet<string> | null): ScoredId[] {
    if (!this.index || query.length !== this.index.dimensions) return [];
    return this.index.search(query, k, allowed);
  }
}
