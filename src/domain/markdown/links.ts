import { linkKeyForFileName, normalizeTag } from '../text';
import type { ExtractedLink } from '../types';
import { maskCode } from './structure';

export interface ParsedWikilink {
  target: string;
  heading: string | null;
  alias: string | null;
}

/** Parses the inside of `[[...]]`: "Note", "Note|Alias", "Note#Heading", "Note#Heading|Alias". */
export function parseWikilinkInner(inner: string): ParsedWikilink {
  const pipe = inner.search(/\\?\|/);
  let targetPart = inner;
  let alias: string | null = null;
  if (pipe >= 0) {
    targetPart = inner.slice(0, pipe);
    const sep = inner[pipe] === '\\' ? 2 : 1;
    alias = inner.slice(pipe + sep).trim() || null;
  }
  const hash = targetPart.indexOf('#');
  let target = targetPart;
  let heading: string | null = null;
  if (hash >= 0) {
    target = targetPart.slice(0, hash);
    heading = targetPart.slice(hash + 1).replace(/^\^/, '').trim() || null;
  }
  return { target: target.trim(), heading, alias };
}

const WIKILINK = /!?\[\[([^[\]\n]+?)\]\]/g;
const MD_LINK = /!?\[([^\]\n]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"\n]*")?\)/g;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const TAG = /(^|[\s(,;!?])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Wikilinks and local Markdown links, ignoring anything inside code. */
export function extractLinks(text: string): ExtractedLink[] {
  const masked = maskCode(text);
  const links: ExtractedLink[] = [];
  for (const m of masked.matchAll(WIKILINK)) {
    const parsed = parseWikilinkInner(text.slice(m.index + m[0].indexOf('[[') + 2, m.index + m[0].length - 2));
    if (!parsed.target) continue; // [[#Heading]] refers to the same note.
    const target = parsed.target;
    links.push({
      kind: 'wikilink',
      target,
      targetKey: linkKeyForFileName(target),
      heading: parsed.heading,
      alias: parsed.alias,
      position: m.index,
    });
  }
  for (const m of masked.matchAll(MD_LINK)) {
    if (m[0].startsWith('!')) continue; // images
    const href = m[2] ?? '';
    if (SCHEME.test(href) || href.startsWith('#')) continue;
    const [pathPart = '', fragment] = href.split('#', 2);
    const decoded = safeDecode(pathPart);
    if (!/\.(md|markdown)$/i.test(decoded)) continue;
    const label = (m[1] ?? '').trim();
    links.push({
      kind: 'markdown',
      target: decoded,
      targetKey: linkKeyForFileName(decoded),
      heading: fragment ? safeDecode(fragment).replace(/-/g, ' ') : null,
      alias: label || null,
      position: m.index,
    });
  }
  return links.sort((a, b) => a.position - b.position);
}

/** Inline `#tags` outside code; numeric-only tags (e.g. issue numbers) are ignored. */
export function extractInlineTags(text: string): string[] {
  const masked = maskCode(text);
  const tags = new Set<string>();
  for (const m of masked.matchAll(TAG)) {
    const tag = m[2] ?? '';
    if (/^[\p{N}_/-]+$/u.test(tag)) continue;
    tags.add(normalizeTag(tag.replace(/[/-]+$/, '')));
  }
  return [...tags];
}

/** Tags from a frontmatter value: `tags: [a, b]`, `tags: "a, b"`, or `tags: a b`. */
export function frontmatterTags(value: unknown): string[] {
  const raw: string[] = [];
  if (Array.isArray(value)) {
    for (const v of value) if (typeof v === 'string' || typeof v === 'number') raw.push(String(v));
  } else if (typeof value === 'string') {
    raw.push(...value.split(/[,\s]+/));
  }
  return raw.map(normalizeTag).filter((t) => t.length > 0);
}

export function frontmatterAliases(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
  if (typeof value === 'string' && value.trim() !== '') return value.split(',').map((v) => v.trim()).filter(Boolean);
  return [];
}

/**
 * Rewrites every `[[wikilink]]` whose file-name key equals `oldKey` so it points to `newName`,
 * keeping folder prefixes, `.md` suffixes, `#heading`, `|alias`, and `!` embeds. Links inside code
 * are left alone. Returns the new text and the number of links changed.
 */
export function renameWikilinks(text: string, oldKey: string, newName: string): { text: string; count: number } {
  const masked = maskCode(text);
  let out = '';
  let last = 0;
  let count = 0;
  for (const m of masked.matchAll(WIKILINK)) {
    const open = m.index + m[0].indexOf('[[') + 2;
    const close = m.index + m[0].length - 2;
    const inner = text.slice(open, close);
    const cut = inner.search(/\\?\||#/);
    const targetPart = cut === -1 ? inner : inner.slice(0, cut);
    const target = targetPart.trim();
    if (!target || linkKeyForFileName(target) !== oldKey) continue;
    const slash = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
    const dir = slash >= 0 ? target.slice(0, slash + 1) : '';
    const ext = /\.(md|markdown)$/i.exec(target)?.[0] ?? '';
    out += text.slice(last, open) + dir + newName + ext + (cut === -1 ? '' : inner.slice(cut));
    last = close;
    count++;
  }
  return { text: out + text.slice(last), count };
}
