import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Database } from '../../src/adapters/sqlite/database';
import { buildFtsQuery, parseQuery, positiveTerms } from '../../src/domain/search/ftsQuery';
import { highlightTerms, parseMarkedSnippet } from '../../src/domain/search/highlight';

describe('FTS5 query builder', () => {
  it.each([
    ['spaced repetition', '"spaced" OR "repetition"'],
    ['spaced AND repetition', '("spaced" AND "repetition")'],
    ['"forgetting curve" ebbinghaus', '"forgetting curve" OR "ebbinghaus"'],
    ['bm25 -vector', '"bm25" NOT "vector"'],
    ['bm25 OR dense NOT sparse', '("bm25" OR "dense") NOT "sparse"'],
    ['a NOT (b) -"c d"', '"a" NOT ("(b)" OR "c d")'],
    ['how does the forgetting curve work', '"forgetting" OR "curve" OR "work"'],
    ['the and of', '"the" OR "and" OR "of"'],
    ['-only -negations', null],
    ['!!! ???', null],
    ['', null],
    ['say "hi', '"say" OR "hi"'],
    ['quote"inside', '"quote""inside"'],
    ['NEAR(a b) col:x ^start *', '"NEAR(a" OR "b)" OR "col:x" OR "^start"'],
  ])('%s → %s', (input, expected) => {
    expect(buildFtsQuery(input)).toBe(expected);
  });

  it('adds a prefix to the trailing bare word only', () => {
    expect(buildFtsQuery('forgetting cur', { prefixLast: true })).toBe('"forgetting" OR "cur"*');
    expect(buildFtsQuery('forgetting cur ', { prefixLast: true })).toBe('"forgetting" OR "cur"');
    expect(buildFtsQuery('"exact phrase"', { prefixLast: true })).toBe('"exact phrase"');
  });

  it('never produces an FTS5 syntax error for arbitrary input', () => {
    const db = Database.open(':memory:');
    db.run('INSERT INTO chunks_fts(rowid, title, heading, body) VALUES (1, ?, ?, ?)', ['t', 'h', 'Știință and NEAR "quotes" * ^ col: (x)']);
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 60 }), fc.constantFrom('"', '""', 'AND', 'OR OR', 'NOT', '-', '*', '^', ':', '(', 'NEAR(', 'a AND', 'OR a', 'NOT a')), fc.boolean(), (input, prefix) => {
        const q = buildFtsQuery(input, { prefixLast: prefix });
        if (q !== null) expect(() => db.all('SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ?', [q])).not.toThrow();
      }),
      { numRuns: 1000 },
    );
    db.close();
  });

  it('exposes positive terms for highlighting', () => {
    expect(positiveTerms('Brașov -bran "turnul cu ceas"')).toEqual(['Brașov', 'turnul cu ceas']);
    expect(parseQuery('x AND y OR z').groups.map((g) => g.map((t) => t.text))).toEqual([['x', 'y'], ['z']]);
  });
});

describe('snippet highlighting', () => {
  it('parses FTS5 marker snippets', () => {
    expect(parseMarkedSnippet('a \uE000hit\uE001 b \uE000two\uE001', '\uE000', '\uE001')).toEqual([
      { text: 'a ', hit: false },
      { text: 'hit', hit: true },
      { text: ' b ', hit: false },
      { text: 'two', hit: true },
    ]);
  });

  it('highlights diacritic-insensitively and keeps original characters', () => {
    const parts = highlightTerms('Am vizitat Brașov și Sighișoara în Țara Bârsei.', ['brasov', 'tara']);
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['Brașov', 'Țara']);
    expect(parts.map((p) => p.text).join('')).toBe('Am vizitat Brașov și Sighișoara în Țara Bârsei.');
  });

  it('windows long text around the first match', () => {
    const text = `${'filler '.repeat(100)}needle here ${'tail '.repeat(100)}`;
    const parts = highlightTerms(text, ['needle'], 80);
    expect(parts[0]?.text).toBe('…');
    expect(parts.some((p) => p.hit && p.text === 'needle')).toBe(true);
  });
});
