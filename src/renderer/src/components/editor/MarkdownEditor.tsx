import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, LanguageDescription, bracketMatching, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers, placeholder as cmPlaceholder, type DecorationSet } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { tagCompletionSource, wikilinkCompletionSource, type NoteSuggestion } from './completions';

export interface MarkdownEditorHandle {
  view: EditorView | null;
  highlightRange: (from: number, to: number) => void;
  /** Moves the cursor to `pos` and scrolls it to the top of the editor. */
  revealOffset: (pos: number) => void;
  insertText: (text: string) => void;
  focus: () => void;
}

export interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
  readOnly?: boolean;
  /** "markdown" or a file name used to pick a code language. */
  language?: string;
  notes?: readonly NoteSuggestion[];
  tags?: readonly { tag: string; count: number }[];
  placeholder?: string;
}

const setHighlight = StateEffect.define<{ from: number; to: number } | null>();
const highlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setHighlight)) next = e.value && e.value.to > e.value.from ? Decoration.set([Decoration.mark({ class: 'cm-chunk-highlight' }).range(e.value.from, e.value.to)]) : Decoration.none;
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const markdownHighlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.35em', fontWeight: '700' },
  { tag: t.heading2, fontSize: '1.2em', fontWeight: '700' },
  { tag: t.heading3, fontSize: '1.1em', fontWeight: '600' },
  { tag: t.heading, fontWeight: '600' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: 'var(--color-brand-500)' },
  { tag: t.url, color: 'var(--color-brand-500)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)', color: '#c2410c' },
  { tag: t.keyword, color: '#d73a49' },
  { tag: t.string, color: '#22863a' },
  { tag: t.comment, color: '#6a737d', fontStyle: 'italic' },
  { tag: t.number, color: '#005cc5' },
  { tag: t.meta, color: '#6a737d' },
  { tag: t.processingInstruction, color: '#6a737d' },
]);

const baseTheme = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: 'inherit' },
  '.cm-content': { padding: '16px 0', caretColor: 'var(--color-brand-500)' },
  '.cm-line': { padding: '0 18px' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: '#94a3b8' },
  '.cm-activeLine': { backgroundColor: 'rgb(148 163 184 / 0.08)' },
  '.cm-tooltip-autocomplete': { borderRadius: '8px', overflow: 'hidden' },
});

/** Markdown is configured synchronously; code languages are lazy-loaded by the effect below. */
function languageExtension(language: string | undefined): Extension {
  return !language || language === 'markdown' ? markdown({ base: markdownLanguage, codeLanguages: languages }) : [];
}

/** CodeMirror 6 editor with [[wikilink]] and #tag autocomplete, Ctrl/Cmd+S, and chunk highlighting. */
export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(function MarkdownEditor({ value, onChange, onSave, readOnly = false, language = 'markdown', notes = [], tags = [], placeholder }, ref) {
  const host = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const notesRef = useRef(notes);
  const tagsRef = useRef(tags);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const readOnlyComp = useRef(new Compartment());
  const langComp = useRef(new Compartment());
  notesRef.current = notes;
  tagsRef.current = tags;
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useImperativeHandle(ref, () => ({
    get view() {
      return viewRef.current;
    },
    highlightRange(from, to) {
      const view = viewRef.current;
      if (!view) return;
      const len = view.state.doc.length;
      const a = Math.max(0, Math.min(from, len));
      const b = Math.max(a, Math.min(to, len));
      view.dispatch({ effects: [setHighlight.of({ from: a, to: b }), EditorView.scrollIntoView(a, { y: 'start', yMargin: 80 })], selection: { anchor: a } });
    },
    revealOffset(pos) {
      const view = viewRef.current;
      if (!view) return;
      const a = Math.max(0, Math.min(pos, view.state.doc.length));
      view.dispatch({ selection: { anchor: a }, effects: EditorView.scrollIntoView(a, { y: 'start', yMargin: 24 }) });
    },
    insertText(text) {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
      view.focus();
    },
    focus() {
      viewRef.current?.focus();
    },
  }));

  useEffect(() => {
    if (!host.current) return;
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        history(),
        drawSelection(),
        highlightActiveLine(),
        bracketMatching(),
        closeBrackets(),
        highlightSelectionMatches(),
        EditorView.lineWrapping,
        syntaxHighlighting(markdownHighlight),
        baseTheme,
        highlightField,
        langComp.current.of(languageExtension(language)),
        readOnlyComp.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
        autocompletion({ override: [wikilinkCompletionSource(() => notesRef.current), tagCompletionSource(() => tagsRef.current)], activateOnTyping: true, icons: false }),
        keymap.of([
          { key: 'Mod-s', preventDefault: true, run: () => (onSaveRef.current?.(), true) },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          ...completionKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) onChangeRef.current(u.state.doc.toString());
        }),
        ...(placeholder ? [cmPlaceholder(placeholder)] : []),
      ],
    });
    const view = new EditorView({ state, parent: host.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The editor is created once; value/readOnly/language changes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== value) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: readOnlyComp.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) });
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!language || language === 'markdown') {
      view.dispatch({ effects: langComp.current.reconfigure(languageExtension('markdown')) });
      return;
    }
    const desc = LanguageDescription.matchFilename(languages, language);
    if (!desc) {
      view.dispatch({ effects: langComp.current.reconfigure([]) });
      return;
    }
    let cancelled = false;
    void desc.load().then((support) => {
      if (!cancelled) viewRef.current?.dispatch({ effects: langComp.current.reconfigure(support) });
    });
    return () => {
      cancelled = true;
    };
  }, [language]);

  return <div ref={host} className="h-full min-h-0 overflow-hidden" data-testid="markdown-editor" />;
});
