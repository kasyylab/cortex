import { CompletionContext, acceptCompletion, currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { tagCompletionSource, wikilinkCompletionSource, type NoteSuggestion } from '../../src/renderer/src/components/editor/completions';
import { FrontmatterEditor } from '../../src/renderer/src/components/editor/FrontmatterEditor';
import { fieldsToYaml, joinFrontmatter, parseFields, splitFrontmatter } from '../../src/renderer/src/components/editor/frontmatter';
import { MarkdownEditor, type MarkdownEditorHandle } from '../../src/renderer/src/components/editor/MarkdownEditor';
import { MarkdownPreview } from '../../src/renderer/src/components/markdown/MarkdownPreview';

const NOTES: NoteSuggestion[] = [
  { title: 'Spaced Repetition', aliases: ['SRS'], relPath: 'notes/Spaced Repetition.md' },
  { title: 'Călătorie în Transilvania', aliases: ['Romania Trip'], relPath: 'notes/Călătorie în Transilvania.md' },
  { title: 'Deep Work', aliases: [], relPath: 'notes/Deep Work.md' },
];
const TAGS = [
  { tag: 'learning', count: 3 },
  { tag: 'românia', count: 2 },
];

function complete(source: ReturnType<typeof wikilinkCompletionSource>, doc: string, pos = doc.length) {
  return source(new CompletionContext(EditorState.create({ doc }), pos, false));
}

describe('wikilink and tag completion sources', () => {
  it('suggests note titles after [[ with diacritic-insensitive matching', () => {
    const src = wikilinkCompletionSource(() => NOTES);
    const res = complete(src, 'See [[calat');
    expect(res?.from).toBe(6);
    expect(res?.options.map((o) => o.label)).toEqual(['Călătorie în Transilvania']);
    expect(res?.options[0]?.apply).toBe('Călătorie în Transilvania]]');
    expect(complete(src, 'no link here')).toBeNull();
    expect(complete(src, '[[')?.options).toHaveLength(3);
  });

  it('offers aliases as Title|Alias links and swallows an auto-closed ]]', () => {
    const src = wikilinkCompletionSource(() => NOTES);
    const res = complete(src, '[[srs');
    expect(res?.options.map((o) => [o.label, o.apply])).toEqual([['SRS', 'Spaced Repetition|SRS]]']]);
    const closed = src(new CompletionContext(EditorState.create({ doc: '[[dee]]' }), 5, false));
    expect(closed?.to).toBe(7);
  });

  it('suggests tags after # but not for headings', () => {
    const src = tagCompletionSource(() => TAGS);
    expect(complete(src, 'topic #lea')?.options.map((o) => o.label)).toEqual(['#learning']);
    expect(complete(src, 'trip #roman')?.options.map((o) => o.label)).toEqual(['#românia']);
    expect(complete(src, '#')).toBeNull();
    expect(complete(src, 'a#lea')).toBeNull();
  });
});

describe('MarkdownEditor component', () => {
  it('autocompletes [[wikilinks]] while typing and reports changes', async () => {
    const onChange = vi.fn();
    const ref = createRef<MarkdownEditorHandle>();
    render(<MarkdownEditor ref={ref} value="" onChange={onChange} notes={NOTES} tags={TAGS} />);
    const view = ref.current?.view;
    expect(view).toBeTruthy();
    if (!view) return;
    view.dispatch({ changes: { from: 0, insert: 'Link: [[spa' }, selection: { anchor: 11 } });
    startCompletion(view);
    await waitFor(() => expect(currentCompletions(view.state).map((c) => c.label)).toContain('Spaced Repetition'));
    // CodeMirror ignores accepts within its interaction delay right after the list opens.
    await new Promise((r) => setTimeout(r, 120));
    acceptCompletion(view);
    expect(view.state.doc.toString()).toBe('Link: [[Spaced Repetition]]');
    expect(onChange).toHaveBeenLastCalledWith('Link: [[Spaced Repetition]]');
    expect(screen.getByTestId('markdown-editor')).toBeInTheDocument();
  });

  it('inserts text at the cursor, highlights ranges, and saves with Ctrl+S', () => {
    const onSave = vi.fn();
    const ref = createRef<MarkdownEditorHandle>();
    render(<MarkdownEditor ref={ref} value={'# Note\n\nbody'} onChange={() => undefined} onSave={onSave} />);
    const view = ref.current?.view;
    if (!view) throw new Error('no view');
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    ref.current?.insertText(' [[Deep Work]]');
    expect(view.state.doc.toString()).toBe('# Note\n\nbody [[Deep Work]]');
    ref.current?.highlightRange(8, 12);
    expect(view.dom.querySelector('.cm-chunk-highlight')?.textContent).toBe('body');
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    expect(onSave).toHaveBeenCalled();
  });
});

describe('frontmatter editing', () => {
  it('round-trips frontmatter fields and preserves the body', () => {
    const src = '---\ntitle: Trip\ntags: [a, b]\ndraft: true\nrating: 4\n---\n\n# Body\n';
    const split = splitFrontmatter(src);
    const fields = parseFields(split.yaml);
    expect(fields).toEqual([
      { key: 'title', kind: 'text', value: 'Trip' },
      { key: 'tags', kind: 'list', value: 'a, b' },
      { key: 'draft', kind: 'boolean', value: 'true' },
      { key: 'rating', kind: 'number', value: '4' },
    ]);
    const out = joinFrontmatter(fieldsToYaml(fields), split.body);
    expect(out).toBe('---\ntitle: Trip\ntags:\n  - a\n  - b\ndraft: true\nrating: 4\n---\n\n# Body\n');
    expect(joinFrontmatter('', '\n# Body')).toBe('# Body');
    expect(() => parseFields('- just\n- a list')).toThrow(/mapping/);
  });

  it('edits properties through the structured editor', async () => {
    const onChange = vi.fn();
    render(<FrontmatterEditor content={'---\ntags: [x]\n---\nBody'} onChange={onChange} />);
    const value = screen.getByLabelText('tags value');
    await userEvent.clear(value);
    await userEvent.type(value, 'x, y');
    value.blur();
    expect(onChange).toHaveBeenLastCalledWith('---\ntags:\n  - x\n  - y\n---\nBody');
    await userEvent.click(screen.getByText('Add property'));
    expect(onChange).toHaveBeenLastCalledWith('---\ntags:\n  - x\nproperty: ""\n---\nBody');
  });

  it('flags invalid YAML instead of discarding it', () => {
    render(<FrontmatterEditor content={'---\ntitle: [oops\n---\nBody'} onChange={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Frontmatter YAML is invalid');
  });
});

describe('MarkdownPreview', () => {
  it('renders wikilinks as internal links, math with KaTeX, and code with highlighting', async () => {
    const onOpenLink = vi.fn();
    const { container } = render(<MarkdownPreview source={'Go to [[Deep Work#Rules|the rules]].\n\n$$e^{i\\pi}+1=0$$\n\n```python\nprint("hi")\n```'} onOpenLink={onOpenLink} />);
    await userEvent.click(screen.getByRole('button', { name: 'the rules' }));
    expect(onOpenLink).toHaveBeenCalledWith('Deep Work', 'Rules');
    expect(container.querySelector('.katex')).not.toBeNull();
    expect(container.querySelector('code.hljs, code.language-python')).not.toBeNull();
  });

  it('never renders javascript: links', () => {
    const { container } = render(<MarkdownPreview source="[click](javascript:alert(1))" />);
    expect(container.querySelector('a')?.getAttribute('href') ?? '').not.toContain('javascript');
  });
});
