import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { chunkCode, chunkMarkdown, chunkPdf, chunkPlainText, joinPdfPages } from '../../src/domain/chunking/chunker';
import { findFences, frontmatterEnd } from '../../src/domain/markdown/structure';
import type { ChunkingOptions } from '../../src/domain/types';
import { expectChunkInvariants } from '../helpers/chunkInvariants';

const word = fc.stringMatching(/^[a-zA-Zăâîșț0-9]{1,12}$/);
const sentence = fc.array(word, { minLength: 1, maxLength: 30 }).map((w) => `${w.join(' ')}.`);
const paragraph = fc.array(sentence, { minLength: 1, maxLength: 8 }).map((s) => s.join(' '));
const heading = fc.tuple(fc.integer({ min: 1, max: 4 }), fc.array(word, { minLength: 1, maxLength: 5 })).map(([l, w]) => `${'#'.repeat(l)} ${w.join(' ')}`);
const codeLine = fc.oneof(fc.constant(''), fc.constant('# not a heading'), fc.constant('[[NotALink]] #nottag'), fc.array(word, { maxLength: 8 }).map((w) => `  ${w.join(' ')}`));
const fence = fc
  .tuple(fc.constantFrom('```', '~~~', '````'), fc.constantFrom('', 'ts', 'python'), fc.array(codeLine, { minLength: 0, maxLength: 40 }))
  .map(([m, lang, lines]) => `${m}${lang}\n${lines.join('\n')}\n${m}`);
const listItem = fc.array(word, { minLength: 1, maxLength: 10 }).map((w) => `- ${w.join(' ')}`);
const block = fc.oneof({ weight: 4, arbitrary: paragraph }, { weight: 2, arbitrary: heading }, { weight: 2, arbitrary: fence }, { weight: 1, arbitrary: listItem }, { weight: 1, arbitrary: fc.constant('') });
const frontmatter = fc.option(
  fc.array(word, { minLength: 1, maxLength: 3 }).map((tags) => `---\ntitle: Test\ntags: [${tags.join(', ')}]\n---\n`),
  { nil: '' },
);
const markdownDoc = fc
  .tuple(frontmatter, fc.array(block, { minLength: 0, maxLength: 25 }), fc.constantFrom('\n', '\n\n', '\r\n\r\n'))
  .map(([fm, blocks, sep]) => fm + blocks.join(sep));

const options = fc.record<ChunkingOptions>({
  maxChars: fc.integer({ min: 80, max: 1500 }),
  codeMaxLines: fc.integer({ min: 2, max: 80 }),
  codeOverlapLines: fc.integer({ min: 0, max: 10 }),
});

describe('Markdown chunker properties', () => {
  it('satisfies invariants, keeps fences intact, and is deterministic', () => {
    fc.assert(
      fc.property(markdownDoc, options, (text, opts) => {
        const bodyStart = frontmatterEnd(text);
        const run = () => chunkMarkdown(text, { docKey: 'doc', title: 'Doc', bodyStart, options: opts });
        const chunks = run();
        expectChunkInvariants(text, chunks, { regionStart: bodyStart });
        expect(run()).toEqual(chunks);
        const fences = findFences(text).filter((f) => f.start >= bodyStart);
        for (const f of fences) {
          const fenceText = text.slice(f.start, f.end).trim();
          if (fenceText === '') continue;
          const startTrim = f.start + (text.slice(f.start, f.end).length - text.slice(f.start, f.end).trimStart().length);
          const holder = chunks.find((c) => c.charStart <= startTrim && c.charEnd >= startTrim + fenceText.length);
          expect(holder, `fence at ${f.start} split`).toBeDefined();
        }
        for (const c of chunks) {
          expect(c.headingPath.startsWith('Doc')).toBe(true);
          if (c.text.length > opts.maxChars) {
            const containsFence = fences.some((f) => f.start >= c.charStart && f.start < c.charEnd);
            expect(containsFence, 'only atomic fenced blocks may exceed maxChars').toBe(true);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it('never throws on arbitrary unicode input and still covers all text', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 2000 }), options, (text, opts) => {
        const bodyStart = frontmatterEnd(text);
        expectChunkInvariants(text, chunkMarkdown(text, { docKey: 'k', title: 'T', bodyStart, options: opts }), { regionStart: bodyStart });
      }),
      { numRuns: 300 },
    );
  });

  it('chunk IDs depend on the document key', () => {
    const text = '# A\n\nalpha beta\n\n## B\n\ngamma';
    const a = chunkMarkdown(text, { docKey: 'one', title: 'T', options: { maxChars: 500, codeMaxLines: 10, codeOverlapLines: 2 } });
    const b = chunkMarkdown(text, { docKey: 'two', title: 'T', options: { maxChars: 500, codeMaxLines: 10, codeOverlapLines: 2 } });
    expect(a.map((c) => c.id)).not.toEqual(b.map((c) => c.id));
  });
});

describe('Code and plain-text chunker properties', () => {
  const code = fc.array(codeLine, { maxLength: 300 }).map((l) => l.join('\n'));
  it('code chunks cover everything with bounded overlap', () => {
    fc.assert(
      fc.property(fc.oneof(code, fc.string({ maxLength: 3000 })), options, (text, opts) => {
        const chunks = chunkCode(text, { docKey: 'c', title: 'x.ts', options: opts });
        expectChunkInvariants(text, chunks, { allowOverlap: true });
        expect(chunkCode(text, { docKey: 'c', title: 'x.ts', options: opts })).toEqual(chunks);
        for (const c of chunks) {
          if (c.lineStart !== null && c.lineEnd !== null) expect(c.lineEnd - c.lineStart + 1).toBeLessThanOrEqual(Math.max(1, opts.codeMaxLines));
        }
      }),
      { numRuns: 300 },
    );
  });

  it('hard-splits a single minified line', () => {
    const text = 'x'.repeat(10_000);
    const chunks = chunkCode(text, { docKey: 'm', title: 'min.js', options: { maxChars: 500, codeMaxLines: 50, codeOverlapLines: 5 } });
    expectChunkInvariants(text, chunks, { allowOverlap: true });
    expect(chunks.length).toBe(10);
  });

  it('plain text chunks satisfy invariants', () => {
    fc.assert(
      fc.property(fc.array(paragraph, { maxLength: 20 }).map((p) => p.join('\n\n')), options, (text, opts) => {
        expectChunkInvariants(text, chunkPlainText(text, { docKey: 't', title: 'T', options: opts }));
      }),
    );
  });
});

describe('PDF chunker properties', () => {
  it('assigns exact page numbers and covers every page', () => {
    fc.assert(
      fc.property(fc.array(fc.array(paragraph, { maxLength: 6 }).map((p) => p.join('\n\n')), { minLength: 1, maxLength: 12 }), options, (pageTexts, opts) => {
        const pages = pageTexts.map((text, i) => ({ pageNumber: i + 1, text }));
        const { text, offsets } = joinPdfPages(pages);
        const chunks = chunkPdf(pages, { docKey: 'p', title: 'Paper', options: opts });
        expectChunkInvariants(text, chunks);
        for (const c of chunks) {
          expect(c.pageStart).not.toBeNull();
          expect(c.pageStart).toBe(c.pageEnd);
          const idx = (c.pageStart ?? 1) - 1;
          const pageStart = offsets[idx] ?? 0;
          const pageEnd = pageStart + (pages[idx]?.text.length ?? 0);
          expect(c.charStart).toBeGreaterThanOrEqual(pageStart);
          expect(c.charEnd).toBeLessThanOrEqual(pageEnd);
          expect(c.headingPath).toBe(`Paper > Page ${c.pageStart}`);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe('Markdown chunker examples', () => {
  const opts: ChunkingOptions = { maxChars: 400, codeMaxLines: 40, codeOverlapLines: 4 };

  it('builds heading breadcrumbs and resets them on sibling headings', () => {
    const text = ['---', 'title: X', '---', 'Intro text here.', '', '# Alpha', 'a text', '## Beta', 'b text', '### Gamma', 'g text', '## Delta', 'd text', '# Omega', 'o text'].join('\n');
    const chunks = chunkMarkdown(text, { docKey: 'k', title: 'Note', bodyStart: frontmatterEnd(text), options: opts });
    expect(chunks.map((c) => c.headingPath)).toEqual(['Note', 'Note > Alpha', 'Note > Alpha > Beta', 'Note > Alpha > Beta > Gamma', 'Note > Alpha > Delta', 'Note > Omega']);
    expect(chunks[0]?.text).toBe('Intro text here.');
    expect(chunks[0]?.lineStart).toBe(4);
  });

  it('does not treat # lines inside fences as headings and keeps the fence whole', () => {
    const fenceBody = Array.from({ length: 60 }, (_, i) => (i % 10 === 0 ? '# comment' : `echo line ${i}`)).join('\n');
    const text = `# Script\n\nRun this:\n\n\`\`\`bash\n${fenceBody}\n\`\`\`\n\nDone.`;
    const chunks = chunkMarkdown(text, { docKey: 'k', title: 'N', options: opts });
    const fenceChunk = chunks.find((c) => c.text.includes('```bash'));
    expect(fenceChunk?.text).toContain('echo line 59\n```');
    expect(chunks.every((c) => c.headingPath === 'N > Script')).toBe(true);
  });
});
