/**
 * Converts free-form user input into a safe SQLite FTS5 MATCH expression.
 *
 * Supported syntax: implicit AND, "quoted phrases", `OR` between terms, `-term` / `NOT term`
 * exclusions, and prefix matching of the last bare word (search-as-you-type). Every term is emitted
 * as a double-quoted FTS5 string, so no user input can produce an FTS5 syntax error.
 */

export interface ParsedQuery {
  /** Positive clauses: outer array is AND, inner arrays are OR alternatives. */
  groups: Term[][];
  negated: Term[];
}

export interface Term {
  text: string;
  phrase: boolean;
  prefix: boolean;
}

const HAS_WORD = /[\p{L}\p{N}]/u;

function lex(input: string): { value: string; quoted: boolean; negated: boolean; trailing: boolean }[] {
  const tokens: { value: string; quoted: boolean; negated: boolean; trailing: boolean }[] = [];
  const re = /(-?)"([^"]*)"?|(\S+)/g;
  for (const m of input.matchAll(re)) {
    const end = m.index + m[0].length;
    const trailing = end === input.length;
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

export function parseQuery(input: string, opts: { prefixLast?: boolean } = {}): ParsedQuery {
  const tokens = lex(input.normalize('NFC'));
  const groups: Term[][] = [];
  const negated: Term[] = [];
  let pendingOr = false;
  let pendingNot = false;
  for (const t of tokens) {
    if (!t.quoted && t.value === 'OR' && !t.negated) {
      pendingOr = groups.length > 0;
      continue;
    }
    if (!t.quoted && t.value === 'AND' && !t.negated) continue;
    if (!t.quoted && t.value === 'NOT' && !t.negated) {
      pendingNot = true;
      continue;
    }
    if (!HAS_WORD.test(t.value)) continue;
    const term: Term = {
      text: t.value,
      phrase: t.quoted,
      prefix: Boolean(opts.prefixLast) && !t.quoted && !t.negated && !pendingNot && t.trailing,
    };
    if (t.negated || pendingNot) {
      negated.push(term);
      pendingNot = false;
      pendingOr = false;
      continue;
    }
    if (pendingOr && groups.length > 0) {
      groups[groups.length - 1]?.push(term);
    } else {
      groups.push([term]);
    }
    pendingOr = false;
  }
  return { groups, negated };
}

function quote(term: Term): string {
  const escaped = `"${term.text.replace(/"/g, '""')}"`;
  return term.prefix ? `${escaped}*` : escaped;
}

function group(terms: Term[]): string {
  const parts = terms.map(quote);
  return parts.length === 1 ? (parts[0] ?? '') : `(${parts.join(' OR ')})`;
}

/** Returns the FTS5 expression, or null when the input has no positive terms. */
export function buildFtsQuery(input: string, opts: { prefixLast?: boolean } = {}): string | null {
  const parsed = parseQuery(input, opts);
  if (parsed.groups.length === 0) return null;
  let expr = parsed.groups.map(group).join(' AND ');
  if (parsed.negated.length > 0) {
    if (parsed.groups.length > 1) expr = `(${expr})`;
    expr += ` NOT ${group(parsed.negated)}`;
  }
  return expr;
}

/** Plain positive words of a query (used for snippet highlighting and the mock LLM). */
export function positiveTerms(input: string): string[] {
  return parseQuery(input).groups.flat().map((t) => t.text);
}
