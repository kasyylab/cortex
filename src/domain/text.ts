/**
 * Text utilities shared by indexing, search, and the mock providers.
 * All functions are pure and Unicode-aware.
 */

const COMBINING_MARKS = /[\u0300-\u036f]/g;

/** Removes diacritics: "Știință ăâîșț" -> "Stiinta aaist". Handles Romanian comma-below letters. */
export function foldDiacritics(input: string): string {
  return input.normalize('NFD').replace(COMBINING_MARKS, '').normalize('NFC');
}

/** Lookup key for titles, aliases, and link targets: case-, diacritic-, and whitespace-insensitive. */
export function normalizeKey(input: string): string {
  return foldDiacritics(input).toLowerCase().replace(/[\s_]+/g, ' ').trim();
}

/** Normalizes a tag: strips '#', lower-cases, keeps diacritics (tags are displayed as typed, compared lower-case). */
export function normalizeTag(input: string): string {
  return input.replace(/^#+/, '').trim().toLowerCase();
}

const TOKEN = /[\p{L}\p{N}]+/gu;

/** Lower-cased, diacritic-folded word tokens. */
export function tokenize(input: string): string[] {
  return foldDiacritics(input).toLowerCase().match(TOKEN) ?? [];
}

export function countWords(input: string): number {
  return input.match(TOKEN)?.length ?? 0;
}

/** 32-bit FNV-1a over UTF-16 code units. */
export function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** 32-bit murmur3-style finalized hash, independent from FNV for 64-bit composite IDs. */
function mix32(input: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    let k = Math.imul(input.charCodeAt(i), 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) >>> 0;
  }
  h ^= input.length;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Deterministic 64-bit hash rendered as 16 hex characters. */
export function hash64Hex(input: string): string {
  const a = fnv1a32(input).toString(16).padStart(8, '0');
  const b = mix32(input, 0x9747b28c).toString(16).padStart(8, '0');
  return a + b;
}

/**
 * Key used to resolve links to a file: Markdown notes are addressed by name without extension
 * (`[[Note]]`), every other file by its full name (`[[diagram.pdf]]`, `[[rrf.ts]]`).
 */
export function linkKeyForFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  return normalizeKey(/\.(md|markdown)$/i.test(base) ? base.replace(/\.(md|markdown)$/i, '') : base);
}

/** Title from a file name: strips extension and directories. */
export function titleFromFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/** Small English + Romanian stopword list (diacritic-folded, lower-case). */
export const STOPWORDS: ReadonlySet<string> = new Set(
  (
    'a an and are as at be but by can do does for from has have how i if in into is it its of on or our so that the their them then there these this ' +
    'to was we what when where which who why will with you your about my me not no yes also than too very just should would could ' +
    'si sau de la in pe cu din un o este sunt ce care cum unde cand mai dar ca nu da al ale lui ei el ea pentru prin despre'
  ).split(' '),
);

export function contentTerms(input: string): string[] {
  return tokenize(input).filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** Collapses whitespace for display snippets. */
export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}
