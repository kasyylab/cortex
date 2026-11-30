import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildGraph, nearestDocuments, type GraphDocInput } from '../../src/domain/graph/graph';
import { normalize } from '../../src/domain/search/vector';

const v = (...xs: number[]): Float32Array => normalize(Float32Array.from(xs));

const docs: GraphDocInput[] = [
  { id: 'a', title: 'A', rootId: 'r1', relPath: 'a.md', fileType: 'markdown', tags: ['x'], embedding: v(1, 0, 0) },
  { id: 'b', title: 'B', rootId: 'r1', relPath: 'b.md', fileType: 'markdown', tags: ['y'], embedding: v(0.9, 0.1, 0) },
  { id: 'c', title: 'C', rootId: 'r2', relPath: 'c.md', fileType: 'markdown', tags: ['x'], embedding: v(0, 1, 0) },
  { id: 'd', title: 'D', rootId: 'r2', relPath: 'd.md', fileType: 'markdown', tags: [], embedding: v(0, 0.95, 0.05) },
  { id: 'e', title: 'E', rootId: 'r2', relPath: 'e.md', fileType: 'pdf', tags: [], embedding: null },
];

describe('knowledge graph builder', () => {
  it('deduplicates explicit links, drops self-links, and flags orphans', () => {
    const g = buildGraph(docs, [{ source: 'a', target: 'c' }, { source: 'c', target: 'a' }, { source: 'a', target: 'a' }, { source: 'a', target: 'zzz' }], { includeSemantic: false, threshold: 0.5, maxNeighbors: 3 });
    expect(g.edges).toEqual([{ source: 'a', target: 'c', kind: 'link', weight: 1 }]);
    expect(g.nodes.filter((n) => n.orphan).map((n) => n.id)).toEqual(['b', 'd', 'e']);
    expect(g.nodes.find((n) => n.id === 'a')?.degree).toBe(1);
  });

  it('adds semantic edges above the threshold that are not already explicit links', () => {
    const g = buildGraph(docs, [{ source: 'a', target: 'b' }], { includeSemantic: true, threshold: 0.8, maxNeighbors: 3 });
    expect(g.edges.filter((e) => e.kind === 'link')).toHaveLength(1);
    const semantic = g.edges.filter((e) => e.kind === 'semantic');
    expect(semantic.map((e) => [e.source, e.target].sort().join('-'))).toEqual(['c-d']);
    expect(semantic[0]?.weight).toBeGreaterThan(0.8);
    // Semantic edges do not make a node non-orphan.
    expect(g.nodes.find((n) => n.id === 'c')?.orphan).toBe(true);
    expect(g.nodes.find((n) => n.id === 'c')?.degree).toBe(1);
  });

  it('filters by root and tag', () => {
    expect(buildGraph(docs, [], { rootIds: ['r2'], includeSemantic: false, threshold: 0, maxNeighbors: 1 }).nodes.map((n) => n.id)).toEqual(['c', 'd', 'e']);
    expect(buildGraph(docs, [{ source: 'a', target: 'b' }], { tags: ['X'], includeSemantic: false, threshold: 0, maxNeighbors: 1 })).toEqual({
      nodes: expect.arrayContaining([expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'c' })]) as unknown,
      edges: [],
    });
  });

  it('never creates duplicate undirected edges or edges to excluded nodes', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom('a', 'b', 'c', 'd', 'e', 'q'), fc.constantFrom('a', 'b', 'c', 'd', 'e', 'q'))), fc.double({ min: 0, max: 1, noNaN: true }), (pairs, threshold) => {
        const g = buildGraph(docs, pairs.map(([source, target]) => ({ source, target })), { includeSemantic: true, threshold, maxNeighbors: 2 });
        const keys = g.edges.map((e) => [e.source, e.target].sort().join('|'));
        expect(new Set(keys).size).toBe(keys.length);
        const ids = new Set(g.nodes.map((n) => n.id));
        for (const e of g.edges) {
          expect(ids.has(e.source) && ids.has(e.target)).toBe(true);
          expect(e.source).not.toBe(e.target);
          if (e.kind === 'semantic') expect(e.weight).toBeGreaterThanOrEqual(threshold);
        }
      }),
    );
  });

  it('nearestDocuments excludes ids and respects limit and minimum score', () => {
    const res = nearestDocuments(v(1, 0, 0), docs.map((d) => ({ id: d.id, embedding: d.embedding })), { exclude: new Set(['a']), limit: 2, minScore: 0.1 });
    expect(res.map((r) => r.id)).toEqual(['b']);
  });
});
