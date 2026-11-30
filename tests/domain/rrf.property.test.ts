import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { rrfFuse, rrfMaxScore } from '../../src/domain/search/rrf';
import { TopK, VectorIndex, cosine, dot, normalize } from '../../src/domain/search/vector';

const ids = fc.uniqueArray(fc.stringMatching(/^[a-h]{1,2}$/), { maxLength: 30 });
const k = fc.integer({ min: 1, max: 200 });

describe('RRF fusion properties', () => {
  it('is symmetric in its inputs when weights are equal', () => {
    fc.assert(
      fc.property(ids, ids, k, (a, b, kk) => {
        const ab = rrfFuse([{ ids: a, weight: 1 }, { ids: b, weight: 1 }], kk);
        const ba = rrfFuse([{ ids: b, weight: 1 }, { ids: a, weight: 1 }], kk);
        expect(ab.map((x) => [x.id, x.score])).toEqual(ba.map((x) => [x.id, x.score]));
      }),
    );
  });

  it('scores are positive and bounded by Σw/(k+1)', () => {
    fc.assert(
      fc.property(ids, ids, k, fc.double({ min: 0.01, max: 5, noNaN: true }), fc.double({ min: 0.01, max: 5, noNaN: true }), (a, b, kk, wa, wb) => {
        const lists = [{ ids: a, weight: wa }, { ids: b, weight: wb }];
        const max = rrfMaxScore(lists, kk);
        for (const item of rrfFuse(lists, kk)) {
          expect(item.score).toBeGreaterThan(0);
          expect(item.score).toBeLessThanOrEqual(max + 1e-12);
        }
      }),
    );
  });

  it('is monotonic: moving an item up a list never lowers its score', () => {
    fc.assert(
      fc.property(ids.filter((a) => a.length >= 2), ids, k, fc.nat(), (a, b, kk, pick) => {
        const i = 1 + (pick % (a.length - 1));
        const promoted = [...a];
        const [item] = promoted.splice(i, 1);
        promoted.splice(i - 1, 0, item as string);
        const before = rrfFuse([{ ids: a, weight: 1 }, { ids: b, weight: 1 }], kk).find((x) => x.id === item)?.score ?? 0;
        const after = rrfFuse([{ ids: promoted, weight: 1 }, { ids: b, weight: 1 }], kk).find((x) => x.id === item)?.score ?? 0;
        expect(after).toBeGreaterThan(before);
      }),
    );
  });

  it('appearing in an additional list strictly increases the score', () => {
    fc.assert(
      fc.property(ids.filter((a) => a.length > 0), k, (a, kk) => {
        const single = rrfFuse([{ ids: a, weight: 1 }, { ids: [], weight: 1 }], kk);
        const both = rrfFuse([{ ids: a, weight: 1 }, { ids: [a[0] as string], weight: 1 }], kk);
        expect(both.find((x) => x.id === a[0])?.score).toBeGreaterThan(single.find((x) => x.id === a[0])?.score ?? 0);
      }),
    );
  });

  it('output is sorted, deterministic, and reports 1-based ranks', () => {
    fc.assert(
      fc.property(ids, ids, k, (a, b, kk) => {
        const fused = rrfFuse([{ ids: a, weight: 1 }, { ids: b, weight: 1 }], kk);
        expect(fused).toEqual(rrfFuse([{ ids: a, weight: 1 }, { ids: b, weight: 1 }], kk));
        for (let i = 1; i < fused.length; i++) expect((fused[i - 1]?.score ?? 0) >= (fused[i]?.score ?? 0)).toBe(true);
        for (const f of fused) {
          expect(f.ranks[0]).toBe(a.includes(f.id) ? a.indexOf(f.id) + 1 : null);
          expect(f.ranks[1]).toBe(b.includes(f.id) ? b.indexOf(f.id) + 1 : null);
        }
        expect(new Set(fused.map((f) => f.id))).toEqual(new Set([...a, ...b]));
      }),
    );
  });

  it('breaks exact ties by best rank, then id', () => {
    // x: ranks (1, 3); y: ranks (3, 1) => equal scores and equal best rank, so id decides.
    const fused = rrfFuse([{ ids: ['x', 'm', 'y'], weight: 1 }, { ids: ['y', 'n', 'x'], weight: 1 }], 60);
    expect(fused[0]?.score).toBeCloseTo(fused[1]?.score ?? 0, 15);
    expect(fused.slice(0, 2).map((f) => f.id)).toEqual(['x', 'y']);
    // Duplicates inside one list count once, at their best rank.
    expect(rrfFuse([{ ids: ['a', 'a'], weight: 1 }], 60)[0]?.score).toBeCloseTo(1 / 61, 12);
  });

  it('rejects invalid parameters', () => {
    expect(() => rrfFuse([{ ids: ['a'], weight: 1 }], Number.NaN)).toThrow(RangeError);
    expect(() => rrfFuse([{ ids: ['a'], weight: -1 }], 60)).toThrow(RangeError);
  });
});

const vec = (dim: number) => fc.array(fc.float({ min: -10, max: 10, noNaN: true, noDefaultInfinity: true }), { minLength: dim, maxLength: dim }).map((a) => Float32Array.from(a));

describe('vector math properties', () => {
  it('cosine is symmetric, bounded, and scale-invariant', () => {
    fc.assert(
      fc.property(vec(16), vec(16), fc.double({ min: 0.1, max: 100, noNaN: true }), (a, b, s) => {
        const c = cosine(a, b);
        expect(c).toBeGreaterThanOrEqual(-1);
        expect(c).toBeLessThanOrEqual(1);
        expect(cosine(b, a)).toBeCloseTo(c, 5);
        const scaled = a.map((x) => x * s);
        if (dot(a, a) > 1e-3 && dot(b, b) > 1e-3) expect(cosine(scaled, b)).toBeCloseTo(c, 3);
      }),
    );
  });

  it('normalize yields unit vectors (or zero) and dot equals cosine afterwards', () => {
    fc.assert(
      fc.property(vec(12), vec(12), (a, b) => {
        const na = normalize(a);
        const nb = normalize(b);
        const len = Math.sqrt(dot(na, na));
        expect(len === 0 || Math.abs(len - 1) < 1e-4).toBe(true);
        if (len > 0 && dot(nb, nb) > 0) expect(dot(na, nb)).toBeCloseTo(cosine(a, b), 4);
      }),
    );
  });

  it('TopK returns exactly the k best items of a full sort', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.stringMatching(/^[a-z]{1,4}$/), fc.double({ min: -1, max: 1, noNaN: true })), { maxLength: 200 }), fc.integer({ min: 0, max: 20 }), (items, kk) => {
        const unique = [...new Map(items).entries()].map(([id, score]) => ({ id, score }));
        const top = new TopK(kk);
        for (const it of unique) top.push(it);
        const expected = [...unique].sort((x, y) => y.score - x.score || (x.id < y.id ? -1 : 1)).slice(0, kk);
        expect(top.result()).toEqual(expected);
      }),
    );
  });

  it('VectorIndex search matches brute force through upserts and removals', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 40 }), vec(8), fc.boolean()), { maxLength: 120 }), vec(8), (ops, query) => {
        const index = new VectorIndex(8, 2);
        const model = new Map<string, Float32Array>();
        for (const [n, v, remove] of ops) {
          const id = `c${n}`;
          if (remove) {
            index.remove(id);
            model.delete(id);
          } else {
            index.upsert(id, v);
            model.set(id, normalize(v));
          }
        }
        expect(index.size).toBe(model.size);
        const got = index.search(query, 5).map((r) => r.id);
        const q = normalize(query);
        const expected = [...model.entries()].map(([id, v]) => ({ id, score: dot(q, v) })).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, 5);
        expect(got.length).toBe(expected.length);
        const gotScores = index.search(query, 5).map((r) => r.score);
        expected.forEach((e, i) => expect(gotScores[i]).toBeCloseTo(e.score, 4));
      }),
    );
  });

  it('VectorIndex respects the allowed set and rejects wrong dimensions', () => {
    const index = new VectorIndex(3);
    index.upsert('a', Float32Array.from([1, 0, 0]));
    index.upsert('b', Float32Array.from([0.9, 0.1, 0]));
    expect(index.upsert('bad', Float32Array.from([1, 0]))).toBe(false);
    expect(index.search(Float32Array.from([1, 0, 0]), 5, new Set(['b'])).map((r) => r.id)).toEqual(['b']);
    expect(index.search(Float32Array.from([1, 0]), 5)).toEqual([]);
  });
});
