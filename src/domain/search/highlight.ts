import { foldDiacritics } from '../text';

export interface HighlightPart {
  text: string;
  hit: boolean;
}

/** Splits FTS5 snippet output (with marker characters) into highlighted parts. */
export function parseMarkedSnippet(snippet: string, open: string, close: string): HighlightPart[] {
  const parts: HighlightPart[] = [];
  let rest = snippet;
  while (rest.length > 0) {
    const o = rest.indexOf(open);
    if (o === -1) {
      parts.push({ text: rest, hit: false });
      break;
    }
    if (o > 0) parts.push({ text: rest.slice(0, o), hit: false });
    const c = rest.indexOf(close, o + open.length);
    const end = c === -1 ? rest.length : c;
    parts.push({ text: rest.slice(o + open.length, end), hit: true });
    rest = c === -1 ? '' : rest.slice(c + close.length);
  }
  return parts.filter((p) => p.text.length > 0);
}

/** Folds each UTF-16 unit independently so offsets map 1:1 between original and folded text. */
function foldPerChar(text: string): string {
  let out = '';
  for (const ch of text) {
    const f = foldDiacritics(ch).toLowerCase();
    out += f.length === ch.length ? f : ch.toLowerCase().slice(0, ch.length).padEnd(ch.length, ' ');
  }
  return out;
}

/**
 * Builds a display snippet around the first match of any term (diacritic- and case-insensitive)
 * and marks every whole-word-prefix occurrence of the terms.
 */
export function highlightTerms(text: string, terms: readonly string[], maxLength = 240): HighlightPart[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  const folded = foldPerChar(clean);
  const needles = [...new Set(terms.map((t) => foldDiacritics(t).toLowerCase()).filter((t) => t.length > 1))].sort((a, b) => b.length - a.length);
  let first = -1;
  for (const n of needles) {
    const i = folded.indexOf(n);
    if (i !== -1 && (first === -1 || i < first)) first = i;
  }
  let start = 0;
  if (first > maxLength / 3) start = Math.max(0, clean.lastIndexOf(' ', first - Math.floor(maxLength / 4)) + 1);
  const end = Math.min(clean.length, start + maxLength);
  const window = clean.slice(start, end);
  const fwin = folded.slice(start, end);
  const marks = new Uint8Array(window.length);
  for (const n of needles) {
    let i = fwin.indexOf(n);
    while (i !== -1) {
      const before = i === 0 ? ' ' : fwin.charAt(i - 1);
      if (!/[\p{L}\p{N}]/u.test(before)) marks.fill(1, i, i + n.length);
      i = fwin.indexOf(n, i + 1);
    }
  }
  const parts: HighlightPart[] = [];
  if (start > 0) parts.push({ text: '…', hit: false });
  let cur = '';
  let curHit = false;
  for (let i = 0; i < window.length; i++) {
    const hit = marks[i] === 1;
    if (hit !== curHit && cur) {
      parts.push({ text: cur, hit: curHit });
      cur = '';
    }
    curHit = hit;
    cur += window.charAt(i);
  }
  if (cur) parts.push({ text: cur, hit: curHit });
  if (end < clean.length) parts.push({ text: '…', hit: false });
  return parts;
}
