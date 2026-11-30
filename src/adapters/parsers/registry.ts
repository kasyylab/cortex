import { CortexError } from '../../domain/errors';
import type { ParsedDocument } from '../../domain/types';
import type { DocumentParser, ParseInput } from '../../ports';
import { DocxParser } from './docx';
import { MarkdownParser } from './markdown';
import { PdfParser } from './pdf';
import { CodeParser, PlainTextParser } from './text';

export class ParserRegistry {
  private readonly byExt = new Map<string, DocumentParser>();

  constructor(parsers: readonly DocumentParser[] = [new MarkdownParser(), new PdfParser(), new DocxParser(), new CodeParser(), new PlainTextParser()]) {
    for (const p of parsers) for (const ext of p.extensions) this.byExt.set(ext, p);
  }

  supports(ext: string): boolean {
    return this.byExt.has(ext.toLowerCase());
  }

  extensions(): string[] {
    return [...this.byExt.keys()];
  }

  async parse(input: ParseInput): Promise<ParsedDocument> {
    const parser = this.byExt.get(input.ext.toLowerCase());
    if (!parser) throw new CortexError('UNSUPPORTED_TYPE', `Unsupported file type: ${input.ext || '(none)'}`);
    return parser.parse(input);
  }
}

/** Shared default instance (parsers are stateless). */
export const defaultParsers = new ParserRegistry();
