import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { averageMetrics, ndcgAtK, parseEvalJsonl, recallAtK, reciprocalRank, scoreCase } from '../../src/domain/eval/metrics';

describe('retrieval metrics', () => {
  it('computes recall, MRR, and NDCG on known examples', () => {
    const retrieved = ['x', 'a', 'y', 'b', 'z'];
    expect(recallAtK(retrieved, ['a', 'b'], 2)).toBe(0.5);
    expect(recallAtK(retrieved, ['a', 'b'], 5)).toBe(1);
    expect(reciprocalRank(retrieved, ['a', 'b'])).toBe(0.5);
    expect(reciprocalRank(retrieved, ['q'])).toBe(0);
    // DCG = 1/log2(3) + 1/log2(5); IDCG = 1 + 1/log2(3)
    expect(ndcgAtK(retrieved, ['a', 'b'], 10)).toBeCloseTo((1 / Math.log2(3) + 1 / Math.log2(5)) / (1 + 1 / Math.log2(3)), 10);
    expect(ndcgAtK(['a', 'b'], ['a', 'b'], 10)).toBe(1);
  });

  it('ignores duplicate retrievals (document-level evaluation)', () => {
    expect(recallAtK(['a', 'a', 'a', 'b'], ['a', 'b'], 2)).toBe(1);
    expect(scoreCase({ query: 'q', expectedDocs: ['b'] }, ['a', 'a', 'b']).mrr).toBe(0.5);
  });

  it('metrics stay within [0, 1] and perfect rankings score 1', () => {
    const docs = fc.uniqueArray(fc.stringMatching(/^[a-j]$/), { minLength: 1, maxLength: 10 });
    fc.assert(
      fc.property(docs, docs, (retrieved, expected) => {
        for (const v of [recallAtK(retrieved, expected, 5), reciprocalRank(retrieved, expected), ndcgAtK(retrieved, expected, 10)]) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1 + 1e-12);
        }
        expect(ndcgAtK(expected, expected, 10)).toBeCloseTo(1, 10);
        expect(reciprocalRank(expected, expected)).toBe(1);
      }),
    );
  });

  it('averages summaries', () => {
    expect(averageMetrics([{ recall5: 1, recall10: 1, mrr: 1, ndcg10: 1 }, { recall5: 0, recall10: 0.5, mrr: 0.5, ndcg10: 0 }])).toEqual({ recall5: 0.5, recall10: 0.75, mrr: 0.75, ndcg10: 0.5 });
    expect(averageMetrics([])).toEqual({ recall5: 0, recall10: 0, mrr: 0, ndcg10: 0 });
  });

  it('parses JSONL datasets with clear errors', () => {
    expect(parseEvalJsonl('{"query":"a","expectedDocs":["x.md"]}\n\n// comment\n{"query":"b","expectedDocs":["y.md","z.md"]}')).toHaveLength(2);
    expect(() => parseEvalJsonl('{"query":"a"}')).toThrow('Line 1: "expectedDocs" must be a non-empty array of strings');
    expect(() => parseEvalJsonl('ok\n')).toThrow('Line 1: invalid JSON');
    expect(() => parseEvalJsonl('{"query":"","expectedDocs":["a"]}')).toThrow(/non-empty string/);
  });
});
