import { describe, expect, it } from 'vitest';
import { ParserRegistry } from '../../src/adapters/parsers/registry';
import { parseMarkdownSource } from '../../src/adapters/parsers/markdown';
import { textFromItems } from '../../src/adapters/parsers/pdf';
import { chunkDocument } from '../../src/domain/chunking';
import { isCortexError } from '../../src/domain/errors';
import { DEFAULT_CHUNKING } from '../../src/domain/types';
import { buildPdf } from '../../scripts/lib/minimalPdf';
import { buildDocx } from '../helpers/docx';
import { expectChunkInvariants } from '../helpers/chunkInvariants';

const registry = new ParserRegistry();
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const input = (fileName: string, bytes: Uint8Array) => ({ path: `/vault/${fileName}`, fileName, ext: fileName.slice(fileName.lastIndexOf('.')).toLowerCase(), bytes });

async function parseError(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return isCortexError(err) ? err.code : `raw:${String(err)}`;
  }
  return 'no error';
}

describe('Markdown parser', () => {
  it('parses frontmatter, tags, aliases, links, and keeps offsets relative to the file', async () => {
    const src = '---\ntitle: Learning How to Learn\naliases: [LHTL, Learning]\ntags: [learning, memory]\ncreated: 2024-03-01\n---\n# Intro\nSee [[Spaced Repetition]] #focus\n';
    const doc = await registry.parse(input('lhtl.md', enc(src)));
    expect(doc.title).toBe('Learning How to Learn');
    expect(doc.aliases).toEqual(['LHTL', 'Learning']);
    expect(doc.tags.sort()).toEqual(['focus', 'learning', 'memory']);
    expect(doc.frontmatter['created']).toBe('2024-03-01T00:00:00.000Z');
    expect(src.slice(doc.bodyStart)).toBe('# Intro\nSee [[Spaced Repetition]] #focus\n');
    expect(src.slice(doc.links[0]?.position ?? 0).startsWith('[[Spaced Repetition]]')).toBe(true);
    const chunks = chunkDocument(doc, 'k', DEFAULT_CHUNKING);
    expectChunkInvariants(doc.text, chunks, { regionStart: doc.bodyStart });
    expect(chunks[0]?.headingPath).toBe('Learning How to Learn > Intro');
  });

  it('tolerates invalid YAML with a warning and indexes the body', () => {
    const doc = parseMarkdownSource('---\ntitle: [unclosed\n  bad: : yaml\n---\nBody text', 'broken.md');
    expect(doc.frontmatter).toEqual({});
    expect(doc.warnings[0]).toMatch(/Invalid YAML frontmatter/);
    expect(doc.title).toBe('broken');
    expect(doc.text.slice(doc.bodyStart)).toBe('Body text');
  });

  it('handles empty frontmatter, BOM, CRLF, and files without frontmatter', () => {
    expect(parseMarkdownSource('---\n---\nhello', 'a.md').text.slice(parseMarkdownSource('---\n---\nhello', 'a.md').bodyStart)).toBe('hello');
    const crlf = parseMarkdownSource('---\r\ntitle: Win\r\n---\r\nline', 'w.md');
    expect(crlf.title).toBe('Win');
    expect(parseMarkdownSource('no frontmatter --- here', 'n.md').bodyStart).toBe(0);
  });

  it('never executes JavaScript frontmatter', async () => {
    const src = '---js\n{ title: (() => { globalThis.__pwned = true; return "x"; })() }\n---\nbody';
    const doc = await registry.parse(input('evil.md', enc(src)));
    expect((globalThis as Record<string, unknown>)['__pwned']).toBeUndefined();
    expect(doc.title).toBe('evil');
  });

  it('keeps Romanian diacritics intact', async () => {
    const doc = await registry.parse(input('călătorie.md', enc('# Brașov și Sighișoara\nȚara Bârsei, înghețată.')));
    expect(doc.title).toBe('călătorie');
    expect(doc.text).toContain('Țara Bârsei, înghețată.');
    expect(doc.links).toEqual([]);
  });
});

describe('PDF parser (pdfjs-dist)', () => {
  it('extracts text page by page with exact page numbers', async () => {
    const bytes = buildPdf(
      [
        { paragraphs: ['Retrieval augmented generation combines search with language models.', 'Second paragraph on page one.'] },
        { paragraphs: ['Reciprocal rank fusion merges ranked lists without score calibration.'] },
        { paragraphs: ['Evaluation uses recall and NDCG.'] },
      ],
      { title: 'RAG Primer' },
    );
    const doc = await registry.parse(input('primer.pdf', bytes));
    expect(doc.title).toBe('RAG Primer');
    expect(doc.pages?.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
    expect(doc.pages?.[1]?.text).toContain('Reciprocal rank fusion');
    const chunks = chunkDocument(doc, 'pdf', DEFAULT_CHUNKING);
    expectChunkInvariants(doc.text, chunks);
    expect(chunks.find((c) => c.text.includes('Reciprocal'))?.pageStart).toBe(2);
    expect(chunks.find((c) => c.text.includes('NDCG'))?.pageStart).toBe(3);
  });

  it('reports encrypted, image-only, corrupted, and truncated PDFs with clear codes', async () => {
    const good = buildPdf([{ paragraphs: ['ok'] }], { title: 'ok' });
    expect(await parseError(registry.parse(input('enc.pdf', buildPdf([{ paragraphs: ['secret'] }], { title: 's', userPassword: 'hunter2' }))))).toBe('PDF_ENCRYPTED');
    expect(await parseError(registry.parse(input('scan.pdf', buildPdf([{ paragraphs: [] }, { paragraphs: [] }], { title: 'scan' }))))).toBe('PDF_NO_TEXT');
    expect(await parseError(registry.parse(input('garbage.pdf', enc('%PDF-1.7\n\u0000\u0001 random garbage'))))).toBe('PDF_INVALID');
    expect(await parseError(registry.parse(input('truncated.pdf', good.subarray(0, 120))))).toBe('PDF_INVALID');
    expect(await parseError(registry.parse(input('empty.pdf', new Uint8Array())))).toBe('PDF_INVALID');
  });

  it('turns large vertical gaps into paragraph breaks', () => {
    const items = [
      { str: 'Line one', hasEOL: true, height: 11, transform: [1, 0, 0, 1, 72, 700] },
      { str: 'Line two', hasEOL: true, height: 11, transform: [1, 0, 0, 1, 72, 685] },
      { str: 'New paragraph', hasEOL: false, height: 11, transform: [1, 0, 0, 1, 72, 640] },
    ];
    expect(textFromItems(items)).toBe('Line one\nLine two\n\nNew paragraph');
  });
});

describe('DOCX parser (mammoth)', () => {
  it('extracts headings and paragraphs as Markdown', async () => {
    const bytes = await buildDocx([
      { style: 'Heading1', text: 'Quarterly Review' },
      { text: 'Revenue grew in Q3 thanks to [[Pricing Strategy]].' },
      { style: 'Heading2', text: 'Risks' },
      { text: 'Supply chain delays în România.' },
    ]);
    const doc = await registry.parse(input('review.docx', bytes));
    expect(doc.fileType).toBe('docx');
    expect(doc.title).toBe('Quarterly Review');
    expect(doc.text).toContain('# Quarterly Review');
    expect(doc.text).toContain('## Risks');
    const chunks = chunkDocument(doc, 'docx', DEFAULT_CHUNKING);
    expect(chunks.find((c) => c.text.includes('Supply chain'))?.headingPath).toBe('Quarterly Review > Quarterly Review > Risks');
  });

  it('fails cleanly on a corrupted DOCX', async () => {
    expect(await parseError(registry.parse(input('bad.docx', enc('not a zip'))))).toBe('PARSE_FAILED');
  });
});

describe('Code and text parsers', () => {
  it('parses code with language and line-ranged chunks', async () => {
    const src = Array.from({ length: 150 }, (_, i) => (i % 20 === 0 ? '' : `export const v${i} = ${i};`)).join('\n');
    const doc = await registry.parse(input('values.ts', enc(src)));
    expect(doc.fileType).toBe('code');
    expect(doc.language).toBe('ts');
    const chunks = chunkDocument(doc, 'code', { maxChars: 1200, codeMaxLines: 40, codeOverlapLines: 5 });
    expectChunkInvariants(doc.text, chunks, { allowOverlap: true });
    expect(chunks[0]?.lineStart).toBe(2);
  });

  it('rejects binary content and unsupported extensions', async () => {
    expect(await parseError(registry.parse(input('x.bin', enc('a'))))).toBe('UNSUPPORTED_TYPE');
    expect(await parseError(registry.parse(input('x.txt', new Uint8Array([104, 0, 105]))))).toMatch(/raw:Error: File looks binary/);
  });
});
