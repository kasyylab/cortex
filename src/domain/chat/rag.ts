import { collapseWhitespace, contentTerms } from '../text';

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatTurn {
  role: ChatRole;
  content: string;
}

export interface ContextChunk {
  /** 1-based citation number. */
  index: number;
  chunkId: string;
  docId: string;
  title: string;
  headingPath: string;
  pageStart: number | null;
  text: string;
}

export const INSUFFICIENT_EVIDENCE =
  "I couldn't find enough evidence in your knowledge base to answer that. Try rephrasing, widening the chat scope, or adding notes on this topic.";

export const CONTEXT_OPEN = '<context>';
export const CONTEXT_CLOSE = '</context>';
export const REWRITE_MARKER = 'Rewrite the final user question into a standalone search query.';

export function systemPrompt(strict: boolean): string {
  const common =
    'You are Cortex, a research assistant for the user\'s personal knowledge base. Cite sources inline with their bracketed numbers, e.g. [1] or [2][3], placed right after the claim they support. Only cite numbers that exist in the context. Be concise and use Markdown.';
  return strict
    ? `${common} STRICT GROUNDING: answer only with facts stated in the numbered context. If the context does not contain the answer, reply exactly: "${INSUFFICIENT_EVIDENCE}" Do not use outside knowledge.`
    : `${common} Prefer the numbered context. If you add general knowledge that is not in the context, say so explicitly and do not attach citations to it.`;
}

function contextHeader(c: ContextChunk): string {
  const where = [c.headingPath, c.pageStart !== null ? `page ${c.pageStart}` : ''].filter(Boolean).join(', ');
  return `[${c.index}] ${c.title}${where ? ` (${where})` : ''}`;
}

export function formatContext(chunks: readonly ContextChunk[]): string {
  const body = chunks.map((c) => `${contextHeader(c)}\n${c.text.trim()}`).join('\n\n');
  return `${CONTEXT_OPEN}\n${body}\n${CONTEXT_CLOSE}`;
}

/** Messages for a grounded answer: system prompt, prior turns, then context + question. */
export function buildRagMessages(input: { history: readonly ChatTurn[]; question: string; contexts: readonly ContextChunk[]; strict: boolean; maxHistoryTurns?: number }): ChatTurn[] {
  const history = input.history.slice(-(input.maxHistoryTurns ?? 8));
  return [
    { role: 'system', content: systemPrompt(input.strict) },
    ...history,
    { role: 'user', content: `${formatContext(input.contexts)}\n\nQuestion: ${input.question}` },
  ];
}

export function buildRewriteMessages(history: readonly ChatTurn[], question: string): ChatTurn[] {
  const transcript = history
    .slice(-6)
    .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${collapseWhitespace(t.content).slice(0, 400)}`)
    .join('\n');
  return [
    { role: 'system', content: `${REWRITE_MARKER} Resolve pronouns and references using the conversation. Reply with the query only, no quotes or explanation.` },
    { role: 'user', content: `Conversation:\n${transcript}\n\nFinal user question: ${question}` },
  ];
}

/** Cleans an LLM rewrite: first line, no quotes/prefix, bounded length; falls back to the question. */
export function sanitizeRewrite(raw: string, fallback: string): string {
  const line = (raw.split(/\r?\n/).find((l) => l.trim() !== '') ?? '').replace(/^(query|search query)\s*:\s*/i, '').replace(/^["'`]+|["'`]+$/g, '').trim();
  if (line.length < 2 || line.length > 300) return fallback;
  return line;
}

export interface CitationResult {
  content: string;
  /** Distinct valid citation numbers in order of first appearance. */
  used: number[];
  /** Citation numbers that did not map to a retrieved chunk (removed from content). */
  invalid: number[];
}

/** Validates `[n]`, `[n, m]` citations against 1..maxIndex; invalid numbers are removed. */
export function extractCitations(answer: string, maxIndex: number): CitationResult {
  const used: number[] = [];
  const invalid: number[] = [];
  const content = answer.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_m, group: string) => {
    const valid: number[] = [];
    for (const part of group.split(',')) {
      const n = Number(part.trim());
      if (Number.isInteger(n) && n >= 1 && n <= maxIndex) {
        valid.push(n);
        if (!used.includes(n)) used.push(n);
      } else if (!invalid.includes(n)) {
        invalid.push(n);
      }
    }
    return valid.map((n) => `[${n}]`).join('');
  });
  return { content: content.replace(/[ \t]+([.,;:!?])/g, '$1'), used, invalid };
}

/** Parses the numbered context back out of a prompt (used by the deterministic mock LLM). */
export function parseContextFromPrompt(prompt: string): { index: number; title: string; text: string }[] {
  const start = prompt.indexOf(CONTEXT_OPEN);
  const end = prompt.indexOf(CONTEXT_CLOSE);
  if (start === -1 || end === -1 || end < start) return [];
  const body = prompt.slice(start + CONTEXT_OPEN.length, end);
  const out: { index: number; title: string; text: string }[] = [];
  const header = /^\[(\d+)\] (.*)$/gm;
  const matches = [...body.matchAll(header)];
  matches.forEach((m, i) => {
    const textStart = m.index + m[0].length;
    const textEnd = i + 1 < matches.length ? (matches[i + 1]?.index ?? body.length) : body.length;
    out.push({ index: Number(m[1]), title: m[2] ?? '', text: body.slice(textStart, textEnd).trim() });
  });
  return out;
}

function sentences(text: string): string[] {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#+\s.*$/gm, ' ')
    .replace(/^---[\s\S]*?---/m, ' ')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, t: string, a?: string) => a ?? t)
    // Re-join hard-wrapped paragraph lines (but not list items, headings, quotes, or tables).
    .replace(/([^\n])\n(?!\n|\s*[-*+]\s|#|>|\||\s*\d+\.\s)/g, '$1 ')
    .replace(/[*_`>]/g, '');
  return (cleaned.match(/[^.!?\n]+[.!?]?/g) ?? []).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 4);
}

/**
 * Deterministic extractive answer: picks the sentences with the highest query-term overlap and
 * cites their source numbers. Returns the insufficient-evidence message when nothing overlaps.
 */
export function extractiveAnswer(question: string, contexts: readonly { index: number; title: string; text: string }[], strict: boolean): string {
  const terms = new Set(contentTerms(question));
  const qTerms = contentTerms(question);
  // Only long questions are checked for verbatim echoes; short ones naturally recur in answers.
  const questionKey = qTerms.length >= 4 ? qTerms.join(' ') : '';
  const scored: { sentence: string; index: number; score: number; order: number }[] = [];
  let order = 0;
  for (const c of contexts) {
    for (const s of sentences(c.text)) {
      // A sentence that merely quotes the question (e.g. an example prompt) is not evidence.
      if (questionKey.length > 0 && contentTerms(s).join(' ').includes(questionKey)) continue;
      const sTerms = new Set(contentTerms(s));
      let score = 0;
      for (const t of terms) if (sTerms.has(t)) score += 1;
      for (const t of terms) if (!sTerms.has(t) && [...sTerms].some((x) => x.length > 4 && t.length > 4 && x.slice(0, 5) === t.slice(0, 5))) score += 0.5;
      if (score > 0) scored.push({ sentence: s, index: c.index, score, order: order++ });
    }
  }
  if (scored.length === 0) {
    return strict ? INSUFFICIENT_EVIDENCE : `${INSUFFICIENT_EVIDENCE} (General knowledge is not available in offline demo mode.)`;
  }
  const best = scored.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, 3).sort((a, b) => a.order - b.order);
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const b of best) {
    const key = b.sentence.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const s = /[.!?]$/.test(b.sentence) ? b.sentence.slice(0, -1) : b.sentence;
    parts.push(`${s} [${b.index}].`);
  }
  const intro = 'Based on your notes:';
  return `${intro} ${parts.join(' ')}`;
}

/**
 * Replaces citation markers with wikilinks: "decay [1][2]." → "decay [[Forgetting Curve]] [[SRS]]."
 * Repeated links inside one marker group are collapsed; unknown numbers are dropped.
 */
export function citationsToWikilinks(content: string, links: ReadonlyMap<number, string>): string {
  return content
    .replace(/(?:\[\d+\])+/g, (group) => {
      const seen: string[] = [];
      for (const m of group.matchAll(/\[(\d+)\]/g)) {
        const link = links.get(Number(m[1]));
        if (link && !seen.includes(link)) seen.push(link);
      }
      return seen.join(' ');
    })
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ');
}

export interface CitationRef {
  index: number;
  title: string;
  headingPath: string;
  pageStart: number | null;
}

/** Answer Markdown for the clipboard: the answer followed by its numbered sources. */
export function answerToMarkdown(content: string, citations: readonly CitationRef[]): string {
  if (citations.length === 0) return content.trim();
  const sources = [...citations]
    .sort((a, b) => a.index - b.index)
    .map((c) => {
      const where = [c.headingPath && c.headingPath !== c.title ? c.headingPath : '', c.pageStart !== null ? `p. ${c.pageStart}` : ''].filter(Boolean).join(', ');
      return `[${c.index}]: ${c.title}${where ? ` — ${where}` : ''}`;
    });
  return `${content.trim()}\n\n**Sources**\n\n${sources.join('\n')}\n`;
}
