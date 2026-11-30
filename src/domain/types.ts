export type FileType = 'markdown' | 'pdf' | 'docx' | 'code' | 'text';

export const FILE_TYPES: readonly FileType[] = ['markdown', 'pdf', 'docx', 'code', 'text'];

export type RootKind = 'user' | 'inbox' | 'sample';

export interface Root {
  id: string;
  path: string;
  label: string;
  kind: RootKind;
  addedAt: number;
}

/** A chunk as produced by a chunker, before it is bound to a stored document. */
export interface ChunkDraft {
  id: string;
  ordinal: number;
  text: string;
  headingPath: string;
  charStart: number;
  charEnd: number;
  pageStart: number | null;
  pageEnd: number | null;
  lineStart: number | null;
  lineEnd: number | null;
}

export type LinkKind = 'wikilink' | 'markdown';

export interface ExtractedLink {
  kind: LinkKind;
  /** Raw target as written, e.g. "Note Title" or "../notes/other.md". */
  target: string;
  /** Normalized lookup key (see normalizeKey). */
  targetKey: string;
  heading: string | null;
  alias: string | null;
  /** Offset of the link in the source text. */
  position: number;
}

export interface PdfPage {
  pageNumber: number;
  text: string;
}

/** Output of a parser: everything needed to chunk and index a document. */
export interface ParsedDocument {
  fileType: FileType;
  title: string;
  /** Text that chunk offsets refer to (body without frontmatter for Markdown; joined pages for PDF). */
  text: string;
  /** Offset where indexable content starts in `text` (after YAML frontmatter). */
  bodyStart: number;
  frontmatter: Record<string, unknown>;
  aliases: string[];
  tags: string[];
  links: ExtractedLink[];
  pages: PdfPage[] | null;
  warnings: string[];
  /** Language hint for code files (file extension without dot). */
  language: string | null;
}

export interface ChunkingOptions {
  /** Soft maximum characters per chunk for prose. */
  maxChars: number;
  /** Maximum lines per code chunk. */
  codeMaxLines: number;
  /** Overlapping lines between consecutive code chunks. */
  codeOverlapLines: number;
}

export const DEFAULT_CHUNKING: ChunkingOptions = { maxChars: 1200, codeMaxLines: 60, codeOverlapLines: 8 };

export interface SearchFilters {
  fileTypes?: FileType[];
  rootIds?: string[];
  /** All of these tags must be present. */
  tags?: string[];
  /** At least one of these tags must be present (chat scopes). */
  anyTags?: string[];
  docIds?: string[];
  modifiedAfter?: number;
  modifiedBefore?: number;
  frontmatter?: Record<string, string>;
}

export type SearchMode = 'hybrid' | 'lexical' | 'vector';

export interface RrfWeights {
  k: number;
  lexical: number;
  vector: number;
}

export const DEFAULT_RRF: RrfWeights = { k: 60, lexical: 1, vector: 1 };
