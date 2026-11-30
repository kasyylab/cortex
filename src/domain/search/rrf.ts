/**
 * Weighted Reciprocal Rank Fusion: score(d) = Σ_i w_i / (k + rank_i(d)), rank is 1-based and a list
 * that does not contain d contributes 0.
 */

export interface RankedList {
  ids: readonly string[];
  weight: number;
}

export interface FusedItem {
  id: string;
  score: number;
  /** 1-based rank per input list, or null when absent. */
  ranks: (number | null)[];
}

export function rrfFuse(lists: readonly RankedList[], k: number): FusedItem[] {
  if (!(k >= 0) || !Number.isFinite(k)) throw new RangeError('k must be a finite, non-negative number');
  const byId = new Map<string, FusedItem>();
  lists.forEach((list, li) => {
    if (!(list.weight >= 0) || !Number.isFinite(list.weight)) throw new RangeError('weights must be finite and non-negative');
    const seen = new Set<string>();
    list.ids.forEach((id, idx) => {
      if (seen.has(id)) return; // only the best rank of a duplicate counts
      seen.add(id);
      let item = byId.get(id);
      if (!item) {
        item = { id, score: 0, ranks: lists.map(() => null) };
        byId.set(id, item);
      }
      const rank = idx + 1;
      item.ranks[li] = rank;
      item.score += list.weight / (k + rank);
    });
  });
  const bestRank = (item: FusedItem): number => Math.min(...item.ranks.map((r) => r ?? Number.POSITIVE_INFINITY));
  return [...byId.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const br = bestRank(a) - bestRank(b);
    if (br !== 0) return br;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** Upper bound of any fused score for the given lists. */
export function rrfMaxScore(lists: readonly RankedList[], k: number): number {
  return lists.reduce((sum, l) => sum + l.weight / (k + 1), 0);
}
