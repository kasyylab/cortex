import matter from 'gray-matter';
import { extractInlineTags, extractLinks, frontmatterAliases, frontmatterTags } from '../../domain/markdown/links';
import { findHeadings, frontmatterEnd } from '../../domain/markdown/structure';
import { titleFromFileName } from '../../domain/text';
import type { FileType, ParsedDocument } from '../../domain/types';
import type { DocumentParser, ParseInput } from '../../ports';

const refuseEngine = (): never => {
  throw new Error('Executable frontmatter engines are disabled');
};

/** gray-matter engines: YAML only; `---js` / `---javascript` / `---coffee` front matter can never execute. */
const SAFE_ENGINES = { javascript: refuseEngine, js: refuseEngine, coffee: refuseEngine, coffeescript: refuseEngine, cson: refuseEngine };

/** Converts YAML values (Dates etc.) into JSON-safe values. */
function jsonSafe(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

export function decodeText(bytes: Uint8Array): string {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

/** Parses Markdown source (also used for DOCX converted to Markdown). */
export function parseMarkdownSource(text: string, fileName: string, fileType: FileType = 'markdown'): ParsedDocument {
  const warnings: string[] = [];
  const bodyStart = frontmatterEnd(text);
  let frontmatter: Record<string, unknown> = {};
  if (bodyStart > 0) {
    try {
      frontmatter = jsonSafe(matter(text.slice(0, bodyStart), { engines: SAFE_ENGINES }).data);
    } catch (err) {
      warnings.push(`Invalid YAML frontmatter ignored: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
    }
  }
  const body = text.slice(bodyStart);
  const fmTitle = typeof frontmatter['title'] === 'string' && frontmatter['title'].trim() !== '' ? frontmatter['title'].trim() : null;
  const firstH1 = findHeadings(body).find((h) => h.level === 1)?.text ?? null;
  const title = fmTitle ?? (fileType === 'docx' ? firstH1 : null) ?? titleFromFileName(fileName);
  const tags = new Set([...frontmatterTags(frontmatter['tags'] ?? frontmatter['tag']), ...extractInlineTags(body)]);
  const aliases = [...frontmatterAliases(frontmatter['aliases']), ...frontmatterAliases(frontmatter['alias'])];
  const links = extractLinks(body).map((l) => ({ ...l, position: l.position + bodyStart }));
  return { fileType, title, text, bodyStart, frontmatter, aliases, tags: [...tags], links, pages: null, warnings, language: null };
}

export class MarkdownParser implements DocumentParser {
  readonly fileType = 'markdown' as const;
  readonly extensions = ['.md', '.markdown'] as const;

  parse(input: ParseInput): Promise<ParsedDocument> {
    return Promise.resolve(parseMarkdownSource(decodeText(input.bytes), input.fileName));
  }
}
