/**
 * Reciprocal Rank Fusion (Cormack, Clarke & Büttcher, 2009).
 * score(d) = Σ weight_i / (k + rank_i(d)), with 1-based ranks.
 */
export interface RankedList {
  ids: string[];
  weight: number;
}

export function reciprocalRankFusion(lists: RankedList[], k = 60): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.ids.forEach((id, index) => {
      const contribution = list.weight / (k + index + 1);
      scores.set(id, (scores.get(id) ?? 0) + contribution);
    });
  }
  return scores;
}

export function topK(scores: Map<string, number>, k: number): [string, number][] {
  return [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, k);
}

// Example: lexical and semantic rankings for a hybrid search query.
const fused = reciprocalRankFusion([
  { ids: ['bm25-a', 'shared', 'bm25-b'], weight: 1 },
  { ids: ['shared', 'vec-a', 'vec-b'], weight: 1 },
]);
console.log(topK(fused, 3));
