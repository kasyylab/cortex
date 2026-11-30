import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Cortex } from '../../src/application/cortex';
import { cleanupTemps, drain, openCortex } from '../helpers/env';

const SAMPLE = path.resolve(import.meta.dirname, '../../sample_vault');
let cortex: Cortex;
const idOf = (title: string): string => cortex.store.listDocs({ limit: 100 }).find((d) => d.title === title)?.id ?? '';

beforeAll(async () => {
  cortex = await openCortex();
  await cortex.roots.add(SAMPLE, 'sample', 'Sample');
  await drain(cortex);
});

afterAll(async () => {
  await cortex.close();
  cleanupTemps();
});

describe('backlinks, related notes, and graph over the sample vault', () => {
  it('lists backlinks resolved by file name and by alias, with context', () => {
    const backlinks = cortex.graph.backlinks(idOf('Reciprocal Rank Fusion'));
    const titles = backlinks.map((b) => b.title);
    expect(titles).toEqual(expect.arrayContaining(['Hybrid Search', 'Weekly Review 2026-W10']));
    // The weekly review links via the alias [[RRF]].
    const viaAlias = backlinks.find((b) => b.title === 'Weekly Review 2026-W10');
    expect(viaAlias?.context).toContain('[[RRF]]');
    // [[Transilvania]] (alias) and [[Călătorie în Transilvania|Transilvania]] both resolve.
    const trip = cortex.graph.backlinks(idOf('Călătorie în Transilvania')).map((b) => b.title);
    expect(trip).toEqual(expect.arrayContaining(['Rețete Românești', 'Weekly Review 2026-W10', 'Welcome to the Cortex Sample Vault']));
  });

  it('suggests semantically related notes that are not already linked', () => {
    const id = idOf('Vector Embeddings');
    const related = cortex.graph.related(id, 5);
    expect(related.length).toBeGreaterThan(0);
    const linked = cortex.store.linkedDocIds(id);
    expect(related.every((r) => !linked.has(r.docId) && r.docId !== id)).toBe(true);
    expect(related.map((r) => r.title)).toEqual(expect.arrayContaining([expect.stringMatching(/cosine\.py|Reciprocal Rank Fusion|hybrid-retrieval-primer|A Practical Primer/)]));
    for (let i = 1; i < related.length; i++) expect((related[i - 1]?.score ?? 0) >= (related[i]?.score ?? 0)).toBe(true);
  });

  it('builds a graph with explicit and semantic edges and honours filters', () => {
    const g = cortex.graph.graph({ includeSemantic: true });
    expect(g.nodes).toHaveLength(22);
    const linkEdges = g.edges.filter((e) => e.kind === 'link');
    expect(linkEdges.length).toBeGreaterThan(25);
    expect(g.edges.some((e) => e.kind === 'semantic')).toBe(true);
    const orphanTitles = g.nodes.filter((n) => n.orphan).map((n) => n.title);

    expect(orphanTitles).toEqual(expect.arrayContaining(['rrf.ts', 'cosine.py', 'queries.sql']));
    const strict = cortex.graph.graph({ includeSemantic: true, threshold: 0.99 });
    expect(strict.edges.filter((e) => e.kind === 'semantic').length).toBeLessThan(g.edges.filter((e) => e.kind === 'semantic').length);
    const tagged = cortex.graph.graph({ includeSemantic: false, tags: ['architecture'] });
    expect(tagged.nodes.map((n) => n.title).sort()).toEqual(['CQRS', 'Event Sourcing']);
    expect(tagged.edges).toHaveLength(1);
  });
});
