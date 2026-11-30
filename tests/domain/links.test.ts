import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { extractInlineTags, extractLinks, frontmatterAliases, frontmatterTags, parseWikilinkInner } from '../../src/domain/markdown/links';
import { maskCode } from '../../src/domain/markdown/structure';
import { foldDiacritics, normalizeKey } from '../../src/domain/text';

describe('wikilinks', () => {
  it.each([
    ['Note', { target: 'Note', heading: null, alias: null }],
    ['Note|Alias', { target: 'Note', heading: null, alias: 'Alias' }],
    ['Note#Heading', { target: 'Note', heading: 'Heading', alias: null }],
    ['Note#Heading|Alias text', { target: 'Note', heading: 'Heading', alias: 'Alias text' }],
    ['Note#^block-id', { target: 'Note', heading: 'block-id', alias: null }],
    ['Note\\|Table alias', { target: 'Note', heading: null, alias: 'Table alias' }],
    ['  Spaced  ', { target: 'Spaced', heading: null, alias: null }],
    ['#Local heading', { target: '', heading: 'Local heading', alias: null }],
  ])('parses [[%s]]', (inner, expected) => {
    expect(parseWikilinkInner(inner)).toEqual(expected);
  });

  it('extracts wikilinks and local markdown links with positions, ignoring code', () => {
    const text = [
      'See [[Spaced Repetition|SRS]] and [[Zettelkasten#Origins]].',
      'Embed: ![[Diagram]]. Self: [[#Intro]].',
      '`[[InlineCode]]` and [ext](https://example.com/a.md) and [local](../notes/Deep%20Work.md#Rules).',
      '```',
      '[[InFence]] [x](y.md)',
      '```',
      '![img](pic.md)',
    ].join('\n');
    const links = extractLinks(text);
    expect(links.map((l) => [l.kind, l.target, l.targetKey, l.heading, l.alias])).toEqual([
      ['wikilink', 'Spaced Repetition', 'spaced repetition', null, 'SRS'],
      ['wikilink', 'Zettelkasten', 'zettelkasten', 'Origins', null],
      ['wikilink', 'Diagram', 'diagram', null, null],
      ['markdown', '../notes/Deep Work.md', 'deep work', 'Rules', 'local'],
    ]);
    expect(text.slice(links[0]?.position ?? 0).startsWith('[[Spaced')).toBe(true);
  });

  it('normalizes keys across case and Romanian diacritics', () => {
    const [link] = extractLinks('[[Călătorie în Brașov]]');
    expect(link?.targetKey).toBe(normalizeKey('calatorie in BRASOV'));
    expect(foldDiacritics('ăâîșțĂÂÎȘȚşţ')).toBe('aaistAAISTst');
  });

  it('never throws and positions always point at the link', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 500 }), (text) => {
        for (const l of extractLinks(text)) {
          expect(['[', '!'].includes(text.charAt(l.position))).toBe(true);
        }
      }),
    );
  });
});

describe('tags', () => {
  it('extracts unicode tags, nested tags, and ignores headings, code, numbers, and URLs', () => {
    const text = [
      '# Heading is not a tag',
      'Topics: #learning #Productivitate #științe/biologie, (#nested/deep-tag)',
      'Issue #123 and color #fff and https://x.com/#anchor',
      '`#inline-code` ```#notfence```',
      '```',
      '#in-fence',
      '```',
    ].join('\n');
    expect(extractInlineTags(text).sort()).toEqual(['fff', 'learning', 'nested/deep-tag', 'productivitate', 'științe/biologie'].sort());
  });

  it('reads frontmatter tags and aliases in several shapes', () => {
    expect(frontmatterTags(['a', '#B', 3])).toEqual(['a', 'b', '3']);
    expect(frontmatterTags('x, y z')).toEqual(['x', 'y', 'z']);
    expect(frontmatterTags(undefined)).toEqual([]);
    expect(frontmatterAliases(['One', '', 'Two '])).toEqual(['One', 'Two']);
    expect(frontmatterAliases('A, B')).toEqual(['A', 'B']);
    expect(frontmatterAliases(42)).toEqual([]);
  });
});

describe('maskCode', () => {
  it('preserves length and line breaks', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (text) => {
        const masked = maskCode(text);
        expect(masked.length).toBe(text.length);
        for (let i = 0; i < text.length; i++) if (text[i] === '\n') expect(masked[i]).toBe('\n');
      }),
    );
  });
});
