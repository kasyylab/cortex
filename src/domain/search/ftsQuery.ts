import { STOPWORDS, foldDiacritics } from '../text';

/**
 * Converts free-form user input into a safe SQLite FTS5 MATCH expression.
 *
 * Syntax: bare words are OR-ed and ranked by BM25 (like a search engine "match" query), `AND`
 * requires both neighbours, "quoted phrases" match exactly, `-term` / `NOT term` exclude, and the
 * last bare word can be prefix-matched (search-as-you-type). Stopwords are dropped when other terms
 * remain. Every term is emitted as a double-quoted FTS5 string, so no input can produce an FTS5
 * syntax error.
 */

export interface Term {
  text: string;
  phrase: boolean;
  prefix: boolean;
}

export interface ParsedQuery {
  /** Outer array is OR; each inner array is an AND-group. */
  groups: Term[][];
  negated: Term[];
}

const HAS_WORD = /[\p{L}\p{N}]/u;

interface Token {
  value: string;
  quoted: boolean;
  negated: boolean;
  trailing: boolean;
}

function lex(input: string): Token[] {
  const tokens: Token[] = [];
  const re = /(-?)"([^"]*)"?|(\S+)/g;
  for (const m of input.matchAll(re)) {
    const trailing = m.index + m[0].length === input.length;
    if (m[2] !== undefined) {
      tokens.push({ value: m[2], quoted: true, negated: m[1] === '-', trailing: false });
    } else if (m[3] !== undefined) {
      const raw = m[3];
      const negated = raw.startsWith('-') && raw.length > 1;
      tokens.push({ value: negated ? raw.slice(1) : raw, quoted: false, negated, trailing });
    }
  }
  return tokens;
}

const isStopword = (t: Term): boolean => !t.phrase && STOPWORDS.has(foldDiacritics(t.text).toLowerCase());

export function parseQuery(input: string, opts: { prefixLast?: boolean } = {}): ParsedQuery {
  const tokens = lex(input.normalize('NFC'));
  const groups: Term[][] = [];
  const negated: Term[] = [];
  let pendingAnd = false;
  let pendingNot = false;
  for (const t of tokens) {
    if (!t.quoted && !t.negated && (t.value === 'OR' || t.value === 'AND' || t.value === 'NOT')) {
      if (t.value === 'AND') pendingAnd = groups.length > 0;
      if (t.value === 'NOT') pendingNot = true;
      if (t.value === 'OR') pendingAnd = false;
      continue;
    }
    if (!HAS_WORD.test(t.value)) continue;
    const term: Term = { text: t.value, phrase: t.quoted, prefix: Boolean(opts.prefixLast) && !t.quoted && !t.negated && !pendingNot && t.trailing };
    if (t.negated || pendingNot) {
      negated.push(term);
      pendingNot = false;
      pendingAnd = false;
      continue;
    }
    const last = groups[groups.length - 1];
    if (pendingAnd && last) last.push(term);
    else groups.push([term]);
    pendingAnd = false;
  }
  // Drop stopword-only OR alternatives when meaningful terms exist (BM25 would rank them anyway,
  // but they bloat the candidate set).
  const meaningful = groups.filter((g) => g.some((t) => !isStopword(t) || t.prefix));
  return { groups: meaningful.length > 0 ? meaningful : groups, negated };
}

function quote(term: Term): string {
  const escaped = `"${term.text.replace(/"/g, '""')}"`;
  return term.prefix ? `${escaped}*` : escaped;
}

function andGroup(terms: Term[]): string {
  const parts = terms.map(quote);
  return parts.length === 1 ? (parts[0] ?? '') : `(${parts.join(' AND ')})`;
}

/** Returns the FTS5 expression, or null when the input has no positive terms. */
export function buildFtsQuery(input: string, opts: { prefixLast?: boolean } = {}): string | null {
  const parsed = parseQuery(input, opts);
  if (parsed.groups.length === 0) return null;
  let expr = parsed.groups.map(andGroup).join(' OR ');
  if (parsed.negated.length > 0) {
    // NOT binds tighter than OR in FTS5, so the positive side is parenthesized.
    if (parsed.groups.length > 1) expr = `(${expr})`;
    expr += ` NOT ${parsed.negated.length === 1 ? quote(parsed.negated[0] as Term) : `(${parsed.negated.map(quote).join(' OR ')})`}`;
  }
  return expr;
}

/** Positive words of a query (used for snippet highlighting). */
export function positiveTerms(input: string): string[] {
  return parseQuery(input).groups.flat().map((t) => t.text);
}
