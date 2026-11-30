/**
 * Minimal CommonMark-compatible block scanning: lines, fenced code blocks, ATX headings,
 * and code masking (so links/tags inside code are ignored).
 */

export interface Line {
  /** Offset of the first character of the line. */
  start: number;
  /** Offset just past the last character of the line (excluding the line break). */
  end: number;
  text: string;
}

export interface Range {
  start: number;
  end: number;
}

export interface Heading {
  level: number;
  text: string;
  /** Range of the whole heading line. */
  start: number;
  end: number;
}

export function scanLines(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === '\n') {
      let end = i;
      if (end > start && text[end - 1] === '\r') end--;
      lines.push({ start, end, text: text.slice(start, end) });
      start = i + 1;
    }
  }
  return lines;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** Fenced code block ranges, from the start of the opening fence line to the end of the closing line. */
export function findFences(text: string, lines: Line[] = scanLines(text)): Range[] {
  const fences: Range[] = [];
  let open: { char: string; length: number; start: number } | null = null;
  for (const line of lines) {
    if (open === null) {
      const m = FENCE_OPEN.exec(line.text);
      if (m) {
        const marker = m[1] ?? '';
        const info = m[2] ?? '';
        // Backtick fences may not contain backticks in the info string.
        if (marker.startsWith('`') && info.includes('`')) continue;
        open = { char: marker.charAt(0), length: marker.length, start: line.start };
      }
    } else {
      const trimmed = line.text.replace(/^ {0,3}/, '');
      const closing = new RegExp(`^\\${open.char}{${open.length},}\\s*$`);
      if (closing.test(trimmed)) {
        fences.push({ start: open.start, end: line.end });
        open = null;
      }
    }
  }
  if (open !== null) fences.push({ start: open.start, end: text.length });
  return fences;
}

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;

export function findHeadings(text: string, lines: Line[] = scanLines(text), fences: Range[] = findFences(text, lines)): Heading[] {
  const headings: Heading[] = [];
  let f = 0;
  for (const line of lines) {
    while (f < fences.length && (fences[f]?.end ?? 0) < line.start) f++;
    const fence = fences[f];
    if (fence && line.start >= fence.start && line.start <= fence.end) continue;
    const m = ATX.exec(line.text);
    if (m) {
      const hashes = m[1] ?? '#';
      headings.push({ level: hashes.length, text: (m[2] ?? '').trim(), start: line.start, end: line.end });
    }
  }
  return headings;
}

/**
 * Returns a copy of `text` of identical length where fenced code blocks and inline code spans are
 * replaced with spaces (line breaks preserved). Offsets therefore stay valid.
 */
export function maskCode(text: string): string {
  const chars = text.split('');
  const blank = (start: number, end: number): void => {
    for (let i = start; i < end; i++) {
      if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
    }
  };
  for (const fence of findFences(text)) blank(fence.start, fence.end);
  const afterFences = chars.join('');
  const inline = /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
  for (const m of afterFences.matchAll(inline)) {
    const body = m[0];
    // Inline code does not span blank lines.
    if (/\n[ \t]*\n/.test(body)) continue;
    blank(m.index, m.index + body.length);
  }
  return chars.join('');
}

/** Splits YAML frontmatter offsets: returns the offset where the Markdown body starts. */
export function frontmatterEnd(text: string): number {
  const m = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? m[0].length : 0;
}

/** GitHub-style heading slug: "Key Findings!" → "key-findings" (diacritics folded). */
export function headingSlug(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Finds the heading a `[[Note#Heading]]` link points to: exact text (case/diacritic/whitespace
 * insensitive) or slug form (`#key-findings`). Headings inside fenced code are ignored.
 */
export function findHeading(text: string, heading: string): Heading | null {
  const wanted = headingSlug(heading);
  if (!wanted) return null;
  return findHeadings(text).find((h) => headingSlug(h.text) === wanted) ?? null;
}
