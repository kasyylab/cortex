import type * as PdfJsModule from 'pdfjs-dist/legacy/build/pdf.mjs';
import { CortexError } from '../../domain/errors';
import { joinPdfPages } from '../../domain/chunking/chunker';
import { titleFromFileName } from '../../domain/text';
import type { ParsedDocument, PdfPage } from '../../domain/types';
import type { DocumentParser, ParseInput } from '../../ports';

type PdfJs = typeof PdfJsModule;
let pdfjsPromise: Promise<PdfJs> | null = null;

/** Lazily loads the Node-compatible legacy build (ESM, pure JS; no canvas needed for text). */
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

interface TextItemLike {
  str: string;
  hasEOL?: boolean;
  height?: number;
  transform?: number[];
}

function isTextItem(item: unknown): item is TextItemLike {
  return typeof item === 'object' && item !== null && typeof (item as { str?: unknown }).str === 'string';
}

/**
 * Joins pdf.js text items into lines, normalizing whitespace. A vertical gap noticeably larger than
 * the line height becomes a blank line, so paragraphs survive extraction.
 */
export function textFromItems(items: readonly unknown[]): string {
  let out = '';
  let lastY: number | null = null;
  let lineHeight = 0;
  let atLineStart = true;
  for (const item of items) {
    if (!isTextItem(item)) continue;
    const y = item.transform?.[5];
    if (atLineStart && typeof y === 'number' && lastY !== null && item.str.trim() !== '') {
      const gap = lastY - y;
      const typical = lineHeight || item.height || 12;
      if (gap > typical * 1.6) out += '\n';
      if (gap > 0 && gap < typical * 1.6) lineHeight = gap;
    }
    out += item.str;
    if (typeof y === 'number' && item.str.trim() !== '') lastY = y;
    atLineStart = Boolean(item.hasEOL);
    if (item.hasEOL) out += '\n';
  }
  return out
    .replaceAll('\u0000', '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function extractPdfPages(bytes: Uint8Array): Promise<{ pages: PdfPage[]; title: string | null }> {
  const pdfjs = await loadPdfJs();
  // pdf.js takes ownership of (and detaches) the buffer, so pass a copy.
  const data = new Uint8Array(bytes);
  const task = pdfjs.getDocument({ data, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy().catch(() => undefined);
    const name = (err as { name?: string }).name ?? '';
    if (name === 'PasswordException') throw new CortexError('PDF_ENCRYPTED', 'PDF is password-protected (encrypted); Cortex cannot read it.', { cause: err });
    throw new CortexError('PDF_INVALID', `PDF could not be parsed: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  try {
    const pages: PdfPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push({ pageNumber: n, text: textFromItems(content.items) });
      page.cleanup();
    }
    let title: string | null = null;
    try {
      const meta = await doc.getMetadata();
      const info = meta.info as { Title?: unknown } | undefined;
      if (typeof info?.Title === 'string' && info.Title.trim() !== '') title = info.Title.trim();
    } catch {
      title = null;
    }
    return { pages, title };
  } finally {
    await task.destroy();
  }
}

export class PdfParser implements DocumentParser {
  readonly fileType = 'pdf' as const;
  readonly extensions = ['.pdf'] as const;

  async parse(input: ParseInput): Promise<ParsedDocument> {
    const { pages, title } = await extractPdfPages(input.bytes);
    if (pages.every((p) => p.text.trim() === '')) {
      throw new CortexError('PDF_NO_TEXT', `PDF has ${pages.length} page(s) but no extractable text (likely scanned images). OCR is not supported.`);
    }
    const { text } = joinPdfPages(pages);
    return {
      fileType: 'pdf',
      title: title ?? titleFromFileName(input.fileName),
      text,
      bodyStart: 0,
      frontmatter: {},
      aliases: [],
      tags: [],
      links: [],
      pages,
      warnings: [],
      language: null,
    };
  }
}
