import { expect } from 'vitest';
import type { ChunkDraft } from '../../src/domain/types';

/** Asserts the chunker invariants shared by every chunker. */
export function expectChunkInvariants(text: string, chunks: ChunkDraft[], opts: { regionStart?: number; allowOverlap?: boolean } = {}): void {
  const regionStart = opts.regionStart ?? 0;
  chunks.forEach((c, i) => {
    expect(c.ordinal).toBe(i);
    expect(c.text.trim().length).toBeGreaterThan(0);
    expect(text.slice(c.charStart, c.charEnd)).toBe(c.text);
    expect(c.charStart).toBeGreaterThanOrEqual(regionStart);
    expect(c.charEnd).toBeLessThanOrEqual(text.length);
    if (i > 0) {
      const prev = chunks[i - 1] as ChunkDraft;
      expect(c.charStart).toBeGreaterThan(prev.charStart);
      if (!opts.allowOverlap) expect(c.charStart).toBeGreaterThanOrEqual(prev.charEnd);
      else expect(c.charEnd).toBeGreaterThanOrEqual(prev.charEnd);
    }
    if (c.lineStart !== null && c.lineEnd !== null) expect(c.lineEnd).toBeGreaterThanOrEqual(c.lineStart);
  });
  expect(new Set(chunks.map((c) => c.id)).size).toBe(chunks.length);
  // Complete coverage of every non-whitespace character in the chunked region.
  const covered = new Uint8Array(text.length);
  for (const c of chunks) covered.fill(1, c.charStart, c.charEnd);
  for (let i = regionStart; i < text.length; i++) {
    if (!/\s/.test(text.charAt(i)) && covered[i] !== 1) {
      throw new Error(`Character ${JSON.stringify(text.charAt(i))} at ${i} is not covered by any chunk`);
    }
  }
}
