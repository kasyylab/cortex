import { titleFromFileName } from '../../domain/text';
import type { ParsedDocument } from '../../domain/types';
import type { DocumentParser, ParseInput } from '../../ports';
import { decodeText } from './markdown';

export const CODE_EXTENSIONS = [
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.java', '.kt', '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php',
  '.swift', '.sh', '.ps1', '.sql', '.json', '.yaml', '.yml', '.toml', '.css', '.scss', '.html', '.xml', '.lua',
] as const;

export const TEXT_EXTENSIONS = ['.txt', '.text', '.log', '.csv', '.rst', '.org'] as const;

function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

function base(fileType: 'code' | 'text', text: string, input: ParseInput): ParsedDocument {
  return {
    fileType,
    title: fileType === 'code' ? input.fileName : titleFromFileName(input.fileName),
    text,
    bodyStart: 0,
    frontmatter: {},
    aliases: [],
    tags: [],
    links: [],
    pages: null,
    warnings: [],
    language: fileType === 'code' ? input.ext.replace(/^\./, '') : null,
  };
}

export class CodeParser implements DocumentParser {
  readonly fileType = 'code' as const;
  readonly extensions = CODE_EXTENSIONS;

  parse(input: ParseInput): Promise<ParsedDocument> {
    if (looksBinary(input.bytes)) return Promise.reject(new Error('File looks binary; skipped.'));
    return Promise.resolve(base('code', decodeText(input.bytes), input));
  }
}

export class PlainTextParser implements DocumentParser {
  readonly fileType = 'text' as const;
  readonly extensions = TEXT_EXTENSIONS;

  parse(input: ParseInput): Promise<ParsedDocument> {
    if (looksBinary(input.bytes)) return Promise.reject(new Error('File looks binary; skipped.'));
    return Promise.resolve(base('text', decodeText(input.bytes), input));
  }
}
