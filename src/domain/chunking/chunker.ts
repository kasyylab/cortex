import { findFences, findHeadings, scanLines, type Range } from '../markdown/structure';
import { hash64Hex, normalizeKey } from '../text';
import type { ChunkDraft, ChunkingOptions, PdfPage } from '../types';

/**
 * Structure-aware chunkers. Invariants (verified by property tests):
 *  - no chunk is empty or whitespace-only,
 *  - chunk starts are strictly increasing and, except for code overlap, ranges never overlap,
 *  - every non-whitespace character of the chunked region belongs to at least one chunk,
 *  - fenced code blocks are never split,
 *  - chunk IDs are a pure function of (docKey, text, options).
 */

interface Piece extends Range {
  headingPath: string;
  pageStart: number | null;
  pageEnd: number | null;
}

interface Block extends Range {
  atomic: boolean;
}

const isBlank = (s: string): boolean => s.trim().length === 0;

/** Shrinks a range so it starts and ends on non-whitespace. Returns null if nothing is left. */
function trimRange(text: string, start: number, end: number): Range | null {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text.charAt(s))) s++;
  while (e > s && /\s/.test(text.charAt(e - 1))) e--;
  return s < e ? { start: s, end: e } : null;
}

/** Paragraph blocks (separated by blank lines) within [start, end); fenced ranges become atomic blocks. */
function paragraphBlocks(text: string, start: number, end: number, fences: Range[]): Block[] {
  const blocks: Block[] = [];
  let paraStart: number | null = null;
  let pos = start;
  const flush = (until: number): void => {
    if (paraStart !== null) {
      const r = trimRange(text, paraStart, until);
      if (r) blocks.push({ ...r, atomic: false });
      paraStart = null;
    }
  };
  while (pos < end) {
    const fence = fences.find((f) => f.start === pos);
    if (fence) {
      flush(pos);
      const r = trimRange(text, fence.start, Math.min(fence.end, end));
      if (r) blocks.push({ ...r, atomic: true });
      pos = Math.min(fence.end, end);
      continue;
    }
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl === -1 || nl >= end ? end : nl;
    const line = text.slice(pos, lineEnd);
    if (isBlank(line)) {
      flush(pos);
    } else if (paraStart === null) {
      paraStart = pos;
    }
    pos = lineEnd === end ? end : lineEnd + 1;
  }
  flush(end);
  return blocks;
}

/** Splits an over-long prose range at sentence ends, then whitespace, then hard at maxChars. */
function splitLong(text: string, range: Range, maxChars: number): Range[] {
  const out: Range[] = [];
  let s = range.start;
  while (range.end - s > maxChars) {
    const windowEnd = s + maxChars;
    const slice = text.slice(s, windowEnd);
    let cut = -1;
    const sentence = /[.!?;:]\s+/g;
    for (const m of slice.matchAll(sentence)) {
      if (m.index >= maxChars * 0.4) cut = m.index + m[0].length;
    }
    if (cut === -1) {
      const ws = slice.lastIndexOf(' ');
      cut = ws > maxChars * 0.4 ? ws + 1 : maxChars;
    }
    const r = trimRange(text, s, s + cut);
    if (r) out.push(r);
    s += cut;
  }
  const tail = trimRange(text, s, range.end);
  if (tail) out.push(tail);
  return out;
}

/** Greedy packing of blocks into chunks of at most maxChars (atomic blocks may exceed it alone). */
function packBlocks(text: string, blocks: Block[], maxChars: number): Range[] {
  const units: Block[] = [];
  for (const b of blocks) {
    if (!b.atomic && b.end - b.start > maxChars) {
      for (const r of splitLong(text, b, maxChars)) units.push({ ...r, atomic: false });
    } else {
      units.push(b);
    }
  }
  const out: Range[] = [];
  let current: Range | null = null;
  for (const u of units) {
    if (current === null) {
      current = { start: u.start, end: u.end };
    } else if (u.end - current.start <= maxChars) {
      current.end = u.end;
    } else {
      out.push(current);
      current = { start: u.start, end: u.end };
    }
  }
  if (current !== null) out.push(current);
  return out;
}

function lineIndex(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

/** 1-based line number containing offset. */
function lineAt(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export function chunkId(docKey: string, ordinal: number, start: number, end: number, text: string): string {
  return hash64Hex(`${docKey}\u0000${ordinal}\u0000${start}\u0000${end}\u0000${hash64Hex(text)}`);
}

function finalize(text: string, docKey: string, pieces: Piece[]): ChunkDraft[] {
  const starts = lineIndex(text);
  return pieces.map((p, ordinal) => {
    const body = text.slice(p.start, p.end);
    return {
      id: chunkId(docKey, ordinal, p.start, p.end, body),
      ordinal,
      text: body,
      headingPath: p.headingPath,
      charStart: p.start,
      charEnd: p.end,
      pageStart: p.pageStart,
      pageEnd: p.pageEnd,
      lineStart: lineAt(starts, p.start),
      lineEnd: lineAt(starts, Math.max(p.start, p.end - 1)),
    };
  });
}

/**
 * Markdown: sections follow ATX headings (breadcrumb "Title > H1 > H2 > H3"), sections are packed
 * from paragraph blocks, fenced code blocks are atomic. `bodyStart` skips frontmatter.
 */
export function chunkMarkdown(text: string, opts: { docKey: string; title: string; bodyStart?: number; options: ChunkingOptions }): ChunkDraft[] {
  const bodyStart = opts.bodyStart ?? 0;
  const lines = scanLines(text).filter((l) => l.start >= bodyStart);
  const fences = findFences(text, lines);
  const headings = findHeadings(text, lines, fences);
  const pieces: Piece[] = [];
  const stack: { level: number; text: string }[] = [];
  const titleKey = normalizeKey(opts.title);
  // A top-level heading that repeats the document title is not repeated in the breadcrumb.
  const breadcrumb = (): string =>
    [opts.title, ...stack.filter((h, i) => !(i === 0 && normalizeKey(h.text) === titleKey)).map((h) => h.text)].filter((s) => s.length > 0).join(' > ');

  const emitSection = (start: number, end: number): void => {
    const path = breadcrumb();
    for (const r of packBlocks(text, paragraphBlocks(text, start, end, fences), opts.options.maxChars)) {
      pieces.push({ ...r, headingPath: path, pageStart: null, pageEnd: null });
    }
  };

  let sectionStart = bodyStart;
  for (const h of headings) {
    emitSection(sectionStart, h.start);
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= h.level) stack.pop();
    stack.push({ level: h.level, text: h.text });
    sectionStart = h.start;
  }
  emitSection(sectionStart, text.length);
  return finalize(text, opts.docKey, pieces);
}

/** Plain prose: paragraph packing without heading semantics. */
export function chunkPlainText(text: string, opts: { docKey: string; title: string; options: ChunkingOptions }): ChunkDraft[] {
  const pieces = packBlocks(text, paragraphBlocks(text, 0, text.length, []), opts.options.maxChars).map(
    (r): Piece => ({ ...r, headingPath: opts.title, pageStart: null, pageEnd: null }),
  );
  return finalize(text, opts.docKey, pieces);
}

/**
 * Source code: windows of at most `codeMaxLines` lines (and 2×maxChars characters), preferring to end
 * at a blank line, with `codeOverlapLines` lines of overlap. Over-long single lines are hard-split.
 */
export function chunkCode(text: string, opts: { docKey: string; title: string; options: ChunkingOptions }): ChunkDraft[] {
  const { codeMaxLines, codeOverlapLines, maxChars } = opts.options;
  const charLimit = Math.max(200, maxChars * 2);
  const lines = scanLines(text);
  const pieces: Piece[] = [];
  const push = (start: number, end: number): void => {
    const r = trimRange(text, start, end);
    if (r && (pieces.length === 0 || r.start > (pieces[pieces.length - 1]?.start ?? -1))) {
      pieces.push({ ...r, headingPath: opts.title, pageStart: null, pageEnd: null });
    }
  };
  const isLong = (idx: number): boolean => {
    const l = lines[idx];
    return l !== undefined && l.end - l.start > charLimit;
  };
  let i = 0;
  while (i < lines.length) {
    // Windows always begin on a non-blank line, which keeps chunk starts strictly increasing.
    while (i < lines.length && isBlank(lines[i]?.text ?? '')) i++;
    const first = lines[i];
    if (!first) break;
    if (isLong(i)) {
      for (let s = first.start; s < first.end; s += charLimit) push(s, Math.min(first.end, s + charLimit));
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < lines.length && j + 1 - i < codeMaxLines) {
      const next = lines[j + 1];
      if (!next || next.end - first.start > charLimit) break;
      j++;
    }
    if (j + 1 < lines.length) {
      // Prefer a logical boundary: the last blank line in the second half of the window.
      for (let k = j; k > i + Math.floor((j - i) / 2); k--) {
        if (isBlank(lines[k]?.text ?? 'x')) {
          j = k;
          break;
        }
      }
    }
    const last = lines[j] ?? first;
    push(first.start, last.end);
    if (j + 1 >= lines.length) break;
    const overlap = isLong(j + 1) ? 0 : Math.min(codeOverlapLines, Math.max(0, j - i));
    i = Math.max(i + 1, j + 1 - overlap);
  }
  return finalize(text, opts.docKey, pieces);
}

/** Separator used to join PDF pages into one text; chunk offsets refer to the joined text. */
export const PDF_PAGE_SEPARATOR = '\n\n';

export function joinPdfPages(pages: PdfPage[]): { text: string; offsets: number[] } {
  const offsets: number[] = [];
  let text = '';
  pages.forEach((p, i) => {
    if (i > 0) text += PDF_PAGE_SEPARATOR;
    offsets.push(text.length);
    text += p.text;
  });
  return { text, offsets };
}

/** PDF: paragraph packing within each page; every chunk carries its exact page number. */
export function chunkPdf(pages: PdfPage[], opts: { docKey: string; title: string; options: ChunkingOptions }): ChunkDraft[] {
  const { text, offsets } = joinPdfPages(pages);
  const pieces: Piece[] = [];
  pages.forEach((page, idx) => {
    const start = offsets[idx] ?? 0;
    const end = start + page.text.length;
    for (const r of packBlocks(text, paragraphBlocks(text, start, end, []), opts.options.maxChars)) {
      pieces.push({ ...r, headingPath: `${opts.title} > Page ${page.pageNumber}`, pageStart: page.pageNumber, pageEnd: page.pageNumber });
    }
  });
  return finalize(text, opts.docKey, pieces);
}
