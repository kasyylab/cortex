import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { foldDiacritics } from '../../../../domain/text';

export interface NoteSuggestion {
  title: string;
  aliases: string[];
  relPath: string;
}

const fold = (s: string): string => foldDiacritics(s).toLowerCase();

/** `[[` autocomplete over note titles and aliases (diacritic-insensitive). Inserts `Title]]` or `Title|Alias]]`. */
export function wikilinkCompletionSource(getNotes: () => readonly NoteSuggestion[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const match = context.matchBefore(/\[\[[^[\]\n|#]*$/);
    if (!match) return null;
    const typed = match.text.slice(2);
    const q = fold(typed);
    const options: Completion[] = [];
    for (const n of getNotes()) {
      if (!q || fold(n.title).includes(q)) options.push({ label: n.title, detail: n.relPath, type: 'text', apply: `${n.title}]]`, boost: fold(n.title).startsWith(q) ? 2 : 0 });
      for (const a of n.aliases) {
        if (q && fold(a).includes(q) && !fold(n.title).includes(q)) options.push({ label: a, detail: `alias of ${n.title}`, type: 'variable', apply: `${n.title}|${a}]]`, boost: 1 });
      }
    }
    // A following "]]" (auto-closed) is replaced so links never end up with "]]]]".
    const after = context.state.sliceDoc(context.pos, context.pos + 2);
    return {
      from: match.from + 2,
      to: after === ']]' ? context.pos + 2 : context.pos,
      options: options.slice(0, 200),
      validFor: /^[^[\]\n|#]*$/,
    };
  };
}

/** `#tag` autocomplete over existing tags, triggered after whitespace or line start. */
export function tagCompletionSource(getTags: () => readonly { tag: string; count: number }[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const match = context.matchBefore(/(?:^|[\s(,])#[\p{L}\p{N}_/-]*$/u);
    if (!match) return null;
    const hash = match.text.lastIndexOf('#');
    const typed = fold(match.text.slice(hash + 1));
    const line = context.state.doc.lineAt(context.pos);
    // "# " at the start of a line is a heading, not a tag.
    if (match.from + hash === line.from && typed === '' && !context.explicit) return null;
    const options = getTags()
      .filter((t) => fold(t.tag).includes(typed))
      .map((t): Completion => ({ label: `#${t.tag}`, detail: `${t.count} note${t.count === 1 ? '' : 's'}`, type: 'keyword', apply: `#${t.tag}` }));
    if (options.length === 0) return null;
    return { from: match.from + hash, options, validFor: /^#[\p{L}\p{N}_/-]*$/u };
  };
}
