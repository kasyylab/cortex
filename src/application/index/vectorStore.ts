import { VectorIndex, type ScoredId } from '../../domain/search/vector';
import type { Store } from '../../adapters/sqlite/store';

/**
 * Owns the in-memory chunk vector index. Vectors are persisted in SQLite (chunks.embedding) and
 * loaded into one contiguous Float32Array at startup. The dimension is fixed by the first vector;
 * vectors with a different length are counted as mismatched and ignored.
 */
export class VectorStore {
  private index: VectorIndex | null = null;
  mismatched = 0;

  constructor(private readonly store: Store) {}

  get dimensions(): number | null {
    return this.index?.dimensions ?? null;
  }

  get size(): number {
    return this.index?.size ?? 0;
  }

  load(): void {
    this.index = null;
    this.mismatched = 0;
    for (const { id, vector } of this.store.iterateChunkVectors()) this.upsert(id, vector);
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

  clear(): void {
    this.index = null;
    this.mismatched = 0;
  }

  search(query: Float32Array, k: number, allowed: ReadonlySet<string> | null): ScoredId[] {
    if (!this.index || query.length !== this.index.dimensions) return [];
    return this.index.search(query, k, allowed);
  }
}
