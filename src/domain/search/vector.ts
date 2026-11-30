/** Vector math over Float32Array and an in-memory contiguous vector index. */

export function dot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new RangeError(`dimension mismatch: ${a.length} vs ${b.length}`);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] ?? 0) * (b[i] ?? 0);
  return s;
}

export function norm(a: Float32Array): number {
  return Math.sqrt(dot(a, a));
}

/** Returns a new unit-length vector; the zero vector stays zero. */
export function normalize(a: Float32Array): Float32Array {
  const n = norm(a);
  const out = new Float32Array(a.length);
  if (n === 0 || !Number.isFinite(n)) return out;
  for (let i = 0; i < a.length; i++) out[i] = (a[i] ?? 0) / n;
  return out;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  const na = norm(a);
  const nb = norm(b);
  if (na === 0 || nb === 0) return 0;
  return Math.max(-1, Math.min(1, dot(a, b) / (na * nb)));
}

/** Normalized mean of vectors (document-level embedding). */
export function meanVector(vectors: readonly Float32Array[]): Float32Array | null {
  const first = vectors[0];
  if (!first) return null;
  const acc = new Float32Array(first.length);
  for (const v of vectors) {
    if (v.length !== acc.length) continue;
    for (let i = 0; i < v.length; i++) acc[i] = (acc[i] ?? 0) + (v[i] ?? 0);
  }
  return normalize(acc);
}

export function vectorToBytes(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
}

export function bytesToVector(bytes: Uint8Array): Float32Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
}

export interface ScoredId {
  id: string;
  score: number;
}

/** Keeps the k best items by score using a binary min-heap. Ties are broken by id for determinism. */
export class TopK {
  private readonly heap: ScoredId[] = [];

  constructor(private readonly k: number) {}

  private less(a: ScoredId, b: ScoredId): boolean {
    return a.score < b.score || (a.score === b.score && a.id > b.id);
  }

  push(item: ScoredId): void {
    if (this.k <= 0) return;
    const h = this.heap;
    if (h.length < this.k) {
      h.push(item);
      let i = h.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        const hp = h[p];
        const hi = h[i];
        if (!hp || !hi || !this.less(hi, hp)) break;
        h[p] = hi;
        h[i] = hp;
        i = p;
      }
      return;
    }
    const root = h[0];
    if (!root || !this.less(root, item)) return;
    h[0] = item;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let smallest = i;
      let best = h[i] as ScoredId;
      const left = h[l];
      if (left && this.less(left, best)) {
        smallest = l;
        best = left;
      }
      const right = h[r];
      if (right && this.less(right, best)) {
        smallest = r;
        best = right;
      }
      if (smallest === i) break;
      h[smallest] = h[i] as ScoredId;
      h[i] = best;
      i = smallest;
    }
  }

  /** Items sorted by descending score (ties by ascending id). */
  result(): ScoredId[] {
    return [...this.heap].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
}

/**
 * Brute-force cosine index over unit vectors stored in one growable Float32Array.
 * Removal swaps the last slot into the freed slot, so storage stays contiguous.
 */
export class VectorIndex {
  private data: Float32Array;
  private ids: string[] = [];
  private readonly slots = new Map<string, number>();

  constructor(readonly dimensions: number, initialCapacity = 1024) {
    if (!Number.isInteger(dimensions) || dimensions <= 0) throw new RangeError('dimensions must be a positive integer');
    this.data = new Float32Array(dimensions * Math.max(1, initialCapacity));
  }

  get size(): number {
    return this.ids.length;
  }

  has(id: string): boolean {
    return this.slots.has(id);
  }

  /** Inserts or replaces a vector (normalized on insert). Returns false on dimension mismatch. */
  upsert(id: string, vector: Float32Array): boolean {
    if (vector.length !== this.dimensions) return false;
    const unit = normalize(vector);
    let slot = this.slots.get(id);
    if (slot === undefined) {
      slot = this.ids.length;
      if ((slot + 1) * this.dimensions > this.data.length) {
        const grown = new Float32Array(this.data.length * 2);
        grown.set(this.data);
        this.data = grown;
      }
      this.ids.push(id);
      this.slots.set(id, slot);
    }
    this.data.set(unit, slot * this.dimensions);
    return true;
  }

  remove(id: string): void {
    const slot = this.slots.get(id);
    if (slot === undefined) return;
    const lastSlot = this.ids.length - 1;
    const lastId = this.ids[lastSlot];
    if (slot !== lastSlot && lastId !== undefined) {
      this.data.copyWithin(slot * this.dimensions, lastSlot * this.dimensions, (lastSlot + 1) * this.dimensions);
      this.ids[slot] = lastId;
      this.slots.set(lastId, slot);
    }
    this.ids.pop();
    this.slots.delete(id);
  }

  clear(): void {
    this.ids = [];
    this.slots.clear();
  }

  get(id: string): Float32Array | null {
    const slot = this.slots.get(id);
    if (slot === undefined) return null;
    return this.data.slice(slot * this.dimensions, (slot + 1) * this.dimensions);
  }

  /** Top-k by cosine similarity; `allowed` restricts candidates (pre-filtering). */
  search(query: Float32Array, k: number, allowed?: ReadonlySet<string> | null): ScoredId[] {
    if (query.length !== this.dimensions || k <= 0) return [];
    const q = normalize(query);
    const top = new TopK(k);
    const d = this.dimensions;
    for (let s = 0; s < this.ids.length; s++) {
      const id = this.ids[s];
      if (id === undefined || (allowed && !allowed.has(id))) continue;
      let score = 0;
      const base = s * d;
      for (let i = 0; i < d; i++) score += (q[i] ?? 0) * (this.data[base + i] ?? 0);
      top.push({ id, score });
    }
    return top.result();
  }
}
