import type { ChunkDraft, ChunkingOptions, ParsedDocument } from '../types';
import { chunkCode, chunkMarkdown, chunkPdf, chunkPlainText } from './chunker';

/** Picks the structure-aware chunker for a parsed document. */
export function chunkDocument(parsed: ParsedDocument, docKey: string, options: ChunkingOptions): ChunkDraft[] {
  switch (parsed.fileType) {
    case 'markdown':
    case 'docx':
      return chunkMarkdown(parsed.text, { docKey, title: parsed.title, bodyStart: parsed.bodyStart, options });
    case 'pdf':
      return chunkPdf(parsed.pages ?? [], { docKey, title: parsed.title, options });
    case 'code':
      return chunkCode(parsed.text, { docKey, title: parsed.title, options });
    case 'text':
      return chunkPlainText(parsed.text, { docKey, title: parsed.title, options });
  }
}

export * from './chunker';
