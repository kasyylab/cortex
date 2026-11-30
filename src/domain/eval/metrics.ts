/** Retrieval metrics with binary relevance. `retrieved` is a ranked list of document keys. */

function dedupe(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function recallAtK(retrieved: readonly string[], expected: readonly string[], k: number): number {
  const relevant = new Set(expected);
  if (relevant.size === 0) return 0;
  const hits = dedupe(retrieved).slice(0, k).filter((id) => relevant.has(id)).length;
  return hits / relevant.size;
}

export function reciprocalRank(retrieved: readonly string[], expected: readonly string[]): number {
  const relevant = new Set(expected);
  const ranked = dedupe(retrieved);
  const idx = ranked.findIndex((id) => relevant.has(id));
  return idx === -1 ? 0 : 1 / (idx + 1);
}

export function ndcgAtK(retrieved: readonly string[], expected: readonly string[], k: number): number {
  const relevant = new Set(expected);
  if (relevant.size === 0) return 0;
  const ranked = dedupe(retrieved).slice(0, k);
  let dcg = 0;
  ranked.forEach((id, i) => {
    if (relevant.has(id)) dcg += 1 / Math.log2(i + 2);
  });
  let idcg = 0;
  for (let i = 0; i < Math.min(relevant.size, k); i++) idcg += 1 / Math.log2(i + 2);
  return idcg === 0 ? 0 : dcg / idcg;
}

export interface EvalCase {
  query: string;
  expectedDocs: string[];
}

export interface MetricSummary {
  recall5: number;
  recall10: number;
  mrr: number;
  ndcg10: number;
}

export interface CaseResult extends MetricSummary {
  query: string;
  expectedDocs: string[];
  retrieved: string[];
}

export function scoreCase(c: EvalCase, retrieved: readonly string[]): CaseResult {
  return {
    query: c.query,
    expectedDocs: c.expectedDocs,
    retrieved: dedupe(retrieved).slice(0, 10),
    recall5: recallAtK(retrieved, c.expectedDocs, 5),
    recall10: recallAtK(retrieved, c.expectedDocs, 10),
    mrr: reciprocalRank(retrieved, c.expectedDocs),
    ndcg10: ndcgAtK(retrieved, c.expectedDocs, 10),
  };
}

export function averageMetrics(results: readonly MetricSummary[]): MetricSummary {
  const n = results.length;
  if (n === 0) return { recall5: 0, recall10: 0, mrr: 0, ndcg10: 0 };
  const sum = (f: (r: MetricSummary) => number): number => results.reduce((s, r) => s + f(r), 0) / n;
  return { recall5: sum((r) => r.recall5), recall10: sum((r) => r.recall10), mrr: sum((r) => r.mrr), ndcg10: sum((r) => r.ndcg10) };
}

/** Parses a JSONL dataset; blank lines and `//` comments are ignored. Throws with the line number on error. */
export function parseEvalJsonl(source: string): EvalCase[] {
  const cases: EvalCase[] = [];
  source.split(/\r?\n/).forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('//')) return;
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      throw new Error(`Line ${i + 1}: invalid JSON`);
    }
    if (typeof value !== 'object' || value === null) throw new Error(`Line ${i + 1}: expected an object`);
    const rec = value as Record<string, unknown>;
    const query = rec['query'];
    const expected = rec['expectedDocs'];
    if (typeof query !== 'string' || query.trim() === '') throw new Error(`Line ${i + 1}: "query" must be a non-empty string`);
    if (!Array.isArray(expected) || expected.length === 0 || !expected.every((e) => typeof e === 'string')) {
      throw new Error(`Line ${i + 1}: "expectedDocs" must be a non-empty array of strings`);
    }
    cases.push({ query, expectedDocs: expected });
  });
  return cases;
}
