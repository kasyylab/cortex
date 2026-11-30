import mammoth from 'mammoth';
import TurndownService from 'turndown';
import { CortexError } from '../../domain/errors';
import type { ParsedDocument } from '../../domain/types';
import type { DocumentParser, ParseInput } from '../../ports';
import { parseMarkdownSource } from './markdown';

export function createTurndown(): TurndownService {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
  td.remove(['script', 'style', 'noscript', 'iframe', 'form', 'button']);
  return td;
}

/** DOCX → HTML (mammoth, headings preserved) → Markdown (turndown) → Markdown pipeline. */
export class DocxParser implements DocumentParser {
  readonly fileType = 'docx' as const;
  readonly extensions = ['.docx'] as const;

  async parse(input: ParseInput): Promise<ParsedDocument> {
    let html: string;
    let messages: { type: string; message: string }[];
    try {
      const result = await mammoth.convertToHtml({ buffer: Buffer.from(input.bytes) });
      html = result.value;
      messages = result.messages;
    } catch (err) {
      throw new CortexError('PARSE_FAILED', `DOCX could not be read: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    const markdown = createTurndown().turndown(html).trim();
    const parsed = parseMarkdownSource(markdown, input.fileName, 'docx');
    parsed.warnings.push(...messages.filter((m) => m.type === 'error').map((m) => `DOCX: ${m.message}`));
    return parsed;
  }
}
