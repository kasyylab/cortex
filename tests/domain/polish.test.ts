import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { answerToMarkdown, citationsToWikilinks } from '../../src/domain/chat/rag';
import { extractLinks, renameWikilinks } from '../../src/domain/markdown/links';
import { findHeading, headingSlug } from '../../src/domain/markdown/structure';
import { diversifyByDocument } from '../../src/domain/search/diversify';
import { buildAssetUrl, isLocalImageRef, parseAssetUrl } from '../../src/shared/assetUrl';

describe('findHeading ([[Note#Heading]] targets)', () => {
  const text = '---\ntitle: X\n---\n# Forgetting Curve\n\n## Key findings\n\n```\n## Key findings\n```\n\n### Brașov și Râșnov\n';
  it('matches by text, case, diacritics, and slug, ignoring headings in code', () => {
    const h = findHeading(text, 'key findings');
    expect(h?.text).toBe('Key findings');
    expect(text.slice(h?.start ?? 0).startsWith('## Key findings')).toBe(true);
    expect(findHeading(text, 'key-findings')?.start).toBe(h?.start);
    expect(findHeading(text, 'brasov si rasnov')?.level).toBe(3);
    expect(findHeading(text, 'Missing')).toBeNull();
    expect(findHeading(text, '  ')).toBeNull();
    expect(headingSlug('Key Findings!')).toBe('key-findings');
  });
});

describe('renameWikilinks (rename with link updates)', () => {
  it('rewrites only links to the old file name and keeps headings, aliases, folders, embeds, and .md', () => {
    const src = [
      'See [[Old Note]], [[old note#Intro|the intro]], [[notes/Old Note.md]], ![[Old Note]] and [[Old Note\\|table alias]].',
      'Not these: [[Old Notes]], [[Other]], `[[Old Note]]`.',
      '```',
      '[[Old Note]]',
      '```',
    ].join('\n');
    const { text, count } = renameWikilinks(src, 'old note', 'Fresh Name');
    expect(count).toBe(5);
    expect(text).toBe(
      [
        'See [[Fresh Name]], [[Fresh Name#Intro|the intro]], [[notes/Fresh Name.md]], ![[Fresh Name]] and [[Fresh Name\\|table alias]].',
        'Not these: [[Old Notes]], [[Other]], `[[Old Note]]`.',
        '```',
        '[[Old Note]]',
        '```',
      ].join('\n'),
    );
  });

  it('renames links to non-Markdown files by full name', () => {
    expect(renameWikilinks('Code in [[rrf.ts]].', 'rrf.ts', 'fusion.ts')).toEqual({ text: 'Code in [[fusion.ts]].', count: 1 });
  });

  it('after renaming, every former link resolves to the new key and nothing else changes', () => {
    const word = fc.stringMatching(/^[A-Za-z]{1,6}$/);
    fc.assert(
      fc.property(fc.array(fc.oneof(word, fc.constant('[[Target]]'), fc.constant('[[Target#H|a]]'), fc.constant('[[Other]]')), { maxLength: 30 }), (parts) => {
        const src = parts.join(' ');
        const before = extractLinks(src);
        const { text, count } = renameWikilinks(src, 'target', 'Renamed');
        const after = extractLinks(text);
        expect(count).toBe(before.filter((l) => l.targetKey === 'target').length);
        expect(after.map((l) => (l.targetKey === 'renamed' ? 'target' : l.targetKey))).toEqual(before.map((l) => l.targetKey));
        expect(after.some((l) => l.targetKey === 'target')).toBe(false);
      }),
      { numRuns: 1000 },
    );
  });
});

describe('diversifyByDocument (chat retrieval cap)', () => {
  const item = (docId: string, n: number) => ({ docId, id: `${docId}${n}` });

  it('caps chunks per document so other documents are not crowded out', () => {
    const ranked = [item('pdf', 1), item('pdf', 2), item('pdf', 3), item('pdf', 4), item('a', 1), item('pdf', 5), item('b', 1)];
    expect(diversifyByDocument(ranked, 4, 2).map((x) => x.id)).toEqual(['pdf1', 'pdf2', 'a1', 'b1']);
  });

  it('fills remaining slots in rank order when few documents match', () => {
    expect(diversifyByDocument([item('pdf', 1), item('pdf', 2), item('pdf', 3), item('pdf', 4)], 3, 2).map((x) => x.id)).toEqual(['pdf1', 'pdf2', 'pdf3']);
  });

  it('keeps rank order, returns min(limit, n) items, and respects the cap whenever possible', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('a', 'b', 'c', 'd'), { maxLength: 40 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 4 }), (docs, limit, cap) => {
        const items = docs.map((d, i) => ({ docId: d, i }));
        const out = diversifyByDocument(items, limit, cap);
        expect(out.length).toBe(Math.min(limit, items.length));
        expect(out.map((x) => x.i)).toEqual([...out.map((x) => x.i)].sort((a, b) => a - b));
        // The cap is enforceable when the capped items alone can fill the limit.
        const perDoc = new Map<string, number>();
        for (const d of docs) perDoc.set(d, (perDoc.get(d) ?? 0) + 1);
        const capacity = [...perDoc.values()].reduce((sum, n) => sum + Math.min(n, cap), 0);
        if (capacity >= limit) {
          const counts = new Map<string, number>();
          for (const x of out) counts.set(x.docId, (counts.get(x.docId) ?? 0) + 1);
          for (const n of counts.values()) expect(n).toBeLessThanOrEqual(cap);
        }
      }),
      { numRuns: 2000 },
    );
  });
});

describe('answer export', () => {
  it('turns citation markers into wikilinks, collapsing duplicates and dropping unknown numbers', () => {
    const links = new Map([
      [1, '[[Forgetting Curve#The model]]'],
      [2, '[[Spaced Repetition]]'],
    ]);
    expect(citationsToWikilinks('Memory decays [1]. Review helps [2][1]. Same [1][1]. Unknown [9].', links)).toBe(
      'Memory decays [[Forgetting Curve#The model]]. Review helps [[Spaced Repetition]] [[Forgetting Curve#The model]]. Same [[Forgetting Curve#The model]]. Unknown.',
    );
  });

  it('copies the answer with a numbered source list', () => {
    expect(answerToMarkdown('RRF fuses ranks [1].', [{ index: 1, title: 'Primer', headingPath: 'Primer > Page 3', pageStart: 3 }])).toBe('RRF fuses ranks [1].\n\n**Sources**\n\n[1]: Primer — Primer > Page 3, p. 3\n');
    expect(answerToMarkdown('  No sources. ', [])).toBe('No sources.');
  });
});

describe('cortex-asset URLs', () => {
  it('round-trips any note id and relative reference', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-f0-9]{1,24}$/), fc.string({ minLength: 1, maxLength: 80 }).filter((s) => !s.includes('\u0000')), (docId, src) => {
        expect(parseAssetUrl(buildAssetUrl(docId, src))).toEqual({ docId, src });
      }),
      { numRuns: 5000 },
    );
  });

  it('keeps dot-only references intact', () => {
    for (const src of ['.', '..', '...']) expect(parseAssetUrl(buildAssetUrl('d', src))).toEqual({ docId: 'd', src });
  });

  it('rejects foreign schemes and malformed URLs', () => {
    expect(parseAssetUrl('file:///etc/passwd')).toBeNull();
    expect(parseAssetUrl('cortex-asset://other/a/b.png')).toBeNull();
    expect(parseAssetUrl('cortex-asset://doc/only-one-part')).toBeNull();
    expect(parseAssetUrl('not a url')).toBeNull();
  });

  it('treats only scheme-less references as local images', () => {
    for (const s of ['img.png', './a/b.png', '../x.jpg', 'C:\\pics\\a.png', '/abs/a.png']) expect(isLocalImageRef(s), s).toBe(true);
    for (const s of ['https://x.com/a.png', 'data:image/png;base64,AA', 'javascript:alert(1)', '//cdn/a.png', '', '#frag']) expect(isLocalImageRef(s), s).toBe(false);
  });
});
