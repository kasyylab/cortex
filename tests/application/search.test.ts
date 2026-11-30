import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Cortex } from '../../src/application/cortex';
import { cleanupTemps, drain, openCortex, tempDir } from '../helpers/env';

const SAMPLE = path.resolve(import.meta.dirname, '../../sample_vault');
let cortex: Cortex;
let sampleRootId = '';

beforeAll(async () => {
  cortex = await openCortex();
  sampleRootId = (await cortex.roots.add(SAMPLE, 'sample', 'Sample')).id;
  await drain(cortex);
});

afterAll(async () => {
  await cortex.close();
  cleanupTemps();
});

const titles = (r: { results: { title: string }[] }): string[] => r.results.map((x) => x.title);

describe('hybrid search over the sample vault', () => {
  it('indexes the whole sample vault without failures', () => {
    expect(cortex.jobs.counts().failed).toBe(0);
    const m = cortex.store.metrics();
    expect(m.documents).toBe(22);
    expect(m.byType).toMatchObject({ markdown: 18, code: 3, pdf: 1 });
  });

  it('returns fused results with a transparent score breakdown', async () => {
    const res = await cortex.search.search({ query: 'forgetting curve memory decay', mode: 'hybrid', filters: {}, limit: 10 });
    expect(res.results[0]?.title).toBe('Forgetting Curve');
    const top = res.results[0];
    expect(top?.lexicalRank).not.toBeNull();
    expect(top?.vectorRank).not.toBeNull();
    expect(top?.rrfScore).toBeCloseTo(1 / (60 + (top?.lexicalRank ?? 0)) + 1 / (60 + (top?.vectorRank ?? 0)), 10);
    expect(res.ftsQuery).toBe('"forgetting" OR "curve" OR "memory" OR "decay"');
    expect(res.results.some((r) => r.snippet.some((s) => s.hit))).toBe(true);
    expect(res.tookMs).toBeLessThan(200);
  });

  it('matches Romanian text with or without diacritics', async () => {
    for (const q of ['Brasov Sighisoara', 'Brașov Sighișoara', 'cetatea rasnov', 'TARA BARSEI']) {
      const res = await cortex.search.search({ query: q, mode: 'lexical', filters: {}, limit: 5 });
      expect(res.results[0]?.title, q).toBe('Călătorie în Transilvania');
    }
    const recipe = await cortex.search.search({ query: 'mamaliga papanasi', mode: 'lexical', filters: {}, limit: 5 });
    expect(titles(recipe).slice(0, 2).sort()).toEqual(['Călătorie în Transilvania', 'Rețete Românești']);
    expect(recipe.results.find((r) => r.title === 'Rețete Românești')?.snippet.filter((s) => s.hit).map((s) => s.text.toLowerCase())).toEqual(expect.arrayContaining([expect.stringMatching(/^(mămăligă|papanași)$/)]));
  });

  it('supports phrases, AND, exclusions, and prefix search', async () => {
    const phrase = await cortex.search.search({ query: '"nonsense syllables"', mode: 'lexical', filters: {}, limit: 5 });
    expect(new Set(titles(phrase))).toEqual(new Set(['Forgetting Curve']));
    const and = await cortex.search.search({ query: 'cosine AND normalized', mode: 'lexical', filters: {}, limit: 10 });
    expect(and.results.every((r) => /cosine/i.test(r.text) && /normali[sz]ed/i.test(r.text))).toBe(true);
    const excluded = await cortex.search.search({ query: 'notes -zettelkasten', mode: 'lexical', filters: {}, limit: 30 });
    expect(excluded.results.every((r) => !/zettelkasten/i.test(r.text + r.title + r.headingPath))).toBe(true);
    const prefix = await cortex.search.search({ query: 'pomod', mode: 'lexical', filters: {}, limit: 5, prefix: true });
    expect(prefix.results[0]?.title).toBe('Pomodoro Technique');
  });

  it('finds semantically related text with vector-only search', async () => {
    const res = await cortex.search.search({ query: 'reviewing flashcards at growing intervals', mode: 'vector', filters: {}, limit: 5 });
    expect(titles(res)).toContain('Spaced Repetition');
    expect(res.results.every((r) => r.lexicalRank === null && r.vectorRank !== null)).toBe(true);
  });

  it('applies file type, tag, root, date, frontmatter, and document filters', async () => {
    const pdf = await cortex.search.search({ query: 'reciprocal rank fusion', mode: 'hybrid', filters: { fileTypes: ['pdf'] }, limit: 10 });
    expect(pdf.results.length).toBeGreaterThan(0);
    expect(pdf.results.every((r) => r.fileType === 'pdf' && r.pageStart !== null)).toBe(true);
    expect(pdf.results[0]?.pageStart).toBe(3);

    const tagged = await cortex.search.search({ query: 'notes', mode: 'hybrid', filters: { tags: ['architecture'] }, limit: 20 });
    expect(new Set(titles(tagged))).toEqual(new Set(['Event Sourcing', 'CQRS']));

    const fm = await cortex.search.search({ query: 'trip', mode: 'hybrid', filters: { frontmatter: { location: 'brașov' } }, limit: 20 });
    expect(new Set(titles(fm))).toEqual(new Set(['Călătorie în Transilvania']));
    const fmArray = await cortex.search.search({ query: 'rank fusion', mode: 'lexical', filters: { frontmatter: { aliases: 'RRF' } }, limit: 20 });
    expect(new Set(titles(fmArray))).toEqual(new Set(['Reciprocal Rank Fusion']));

    const none = await cortex.search.search({ query: 'memory', mode: 'hybrid', filters: { modifiedAfter: Date.now() + 86_400_000 }, limit: 20 });
    expect(none.results).toEqual([]);

    const otherRoot = await cortex.search.search({ query: 'memory', mode: 'hybrid', filters: { rootIds: ['nope'] }, limit: 20 });
    expect(otherRoot.results).toEqual([]);
    const inRoot = await cortex.search.search({ query: 'memory', mode: 'hybrid', filters: { rootIds: [sampleRootId] }, limit: 20 });
    expect(inRoot.results.length).toBeGreaterThan(0);

    const docId = inRoot.results[0]?.docId ?? '';
    const onlyDoc = await cortex.search.search({ query: 'memory', mode: 'hybrid', filters: { docIds: [docId] }, limit: 20 });
    expect(onlyDoc.results.every((r) => r.docId === docId)).toBe(true);
  });

  it('returns nothing for empty or negation-only queries without errors', async () => {
    expect((await cortex.search.search({ query: '   ', mode: 'hybrid', filters: {}, limit: 5 })).results).toEqual([]);
    const neg = await cortex.search.search({ query: '-memory', mode: 'lexical', filters: {}, limit: 5 });
    expect(neg.ftsQuery).toBeNull();
    expect(neg.results).toEqual([]);
  });

  it('reaches high recall on the bundled evaluation dataset', async () => {
    const report = await cortex.evals.run(path.join(SAMPLE, 'eval', 'retrieval.jsonl'), { rootId: sampleRootId });
    expect(report.missingDocs).toEqual([]);
    expect(report.modes.map((m) => m.mode)).toEqual(['lexical', 'vector', 'hybrid']);
    const hybrid = report.modes.find((m) => m.mode === 'hybrid')?.summary;
    expect(hybrid?.recall10).toBeGreaterThanOrEqual(0.9);
    expect(hybrid?.mrr).toBeGreaterThanOrEqual(0.8);
  });

  it('rejects missing or malformed datasets', async () => {
    await expect(cortex.evals.run(path.join(tempDir(), 'missing.jsonl'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
