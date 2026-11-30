import { EditorView } from '@codemirror/view';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocDetail } from '../../src/shared/schemas';
import { navigate, routes } from '../../src/renderer/src/lib/router';
import { useAppStore } from '../../src/renderer/src/lib/store';
import { NoteDetail } from '../../src/renderer/src/views/NotesView';
import { installFakeApi, type FakeHandlers } from './fakeApi';
import { settings } from './fixtures';

const CONTENT = '---\ntags: [focus]\n---\n# Pomodoro Technique\n\nIntro.\n\n## The cycle\n\nWork 25 minutes.\n\n## Notes\n\nMore.\n';

const detail = (over: Partial<DocDetail> = {}): DocDetail => ({
  id: 'n1',
  rootId: 'r',
  path: '/vault/notes/Pomodoro Technique.md',
  relPath: 'notes/Pomodoro Technique.md',
  title: 'Pomodoro Technique',
  fileType: 'markdown',
  ext: '.md',
  size: CONTENT.length,
  mtimeMs: 0,
  tags: ['focus', 'productivity'],
  wordCount: 9,
  pageCount: null,
  indexedAt: 0,
  content: CONTENT,
  editable: true,
  frontmatter: { tags: ['focus'] },
  aliases: [],
  pages: null,
  warnings: [],
  language: null,
  ...over,
});

function setup(opts: { autoSave?: boolean; delay?: number; heading?: string | null; handlers?: FakeHandlers } = {}) {
  const saves: string[] = [];
  const api = installFakeApi({
    'docs.get': () => detail(),
    'docs.suggest': () => ({ notes: [], tags: [] }),
    'docs.backlinks': () => [{ docId: 'b1', title: 'Deep Work', relPath: 'notes/Deep Work.md', context: 'see [[Pomodoro Technique]]', alias: null, heading: null }],
    'docs.related': () => [],
    'docs.save': ({ content }) => {
      saves.push(content);
      return detail({ content });
    },
    ...opts.handlers,
  });
  act(() => {
    useAppStore.setState({ settings: settings({ editor: { autoSave: opts.autoSave ?? true, autoSaveDelayMs: opts.delay ?? 300 } }), toasts: [] });
  });
  const view = render(<NoteDetail docId="n1" chunkId={null} heading={opts.heading ?? null} />);
  return { api, saves, view };
}

/** Makes the note dirty through the structured frontmatter editor. */
async function edit(): Promise<void> {
  await userEvent.click(await screen.findByText('Add property'));
}

beforeEach(() => {
  window.location.hash = '#/notes/n1';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NoteDetail', () => {
  it('tag chips open Search with the tag filter (bug 5)', async () => {
    setup();
    const chips = await screen.findAllByTestId('tag-chip');
    await userEvent.click(chips[1] as HTMLElement);
    expect(window.location.hash).toBe('#/search?tag=productivity');
  });

  it('scrolls the editor and the preview to a [[Note#Heading]] target (bug 6)', async () => {
    const scrolled: string[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this.textContent ?? '');
    });
    setup({ heading: 'the cycle' });
    await waitFor(() => expect(scrolled).toContain('The cycle'));
    const view = EditorView.findFromDOM(screen.getByTestId('markdown-editor').querySelector('.cm-editor') as HTMLElement);
    expect(view?.state.selection.main.head).toBe(CONTENT.indexOf('## The cycle'));
  });

  it('reports a missing heading instead of scrolling somewhere else', async () => {
    setup({ heading: 'Nowhere' });
    await waitFor(() => expect(useAppStore.getState().toasts.map((t) => t.message)).toContain('Heading “Nowhere” was not found in this note'));
  });

  it('auto-saves after the configured delay without a Save button', async () => {
    const { saves } = setup({ autoSave: true, delay: 300 });
    await edit();
    expect(screen.getByTestId('save-status')).toHaveTextContent('auto-saving');
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull();
    await waitFor(() => expect(saves).toHaveLength(1), { timeout: 3000 });
    expect(saves[0]).toContain('property: ""');
    await waitFor(() => expect(screen.getByTestId('save-status')).toHaveTextContent('Saved'));
  });

  it('flushes a pending auto-save when the note is closed before the delay', async () => {
    const { saves, view } = setup({ autoSave: true, delay: 60_000 });
    await edit();
    expect(saves).toHaveLength(0);
    view.unmount();
    await waitFor(() => expect(saves).toHaveLength(1));
  });

  it('with auto-save off, asks before leaving unsaved changes (Discard and Save)', async () => {
    const { saves } = setup({ autoSave: false });
    await edit();
    act(() => navigate(routes.note('other')));
    expect(window.location.hash).toBe('#/notes/n1');
    expect(await screen.findByTestId('unsaved-dialog')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(window.location.hash).toBe('#/notes/n1');

    act(() => navigate(routes.note('other')));
    await userEvent.click(within(await screen.findByTestId('unsaved-dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(window.location.hash).toBe('#/notes/other'));
    expect(saves).toHaveLength(1);
  });

  it('with auto-save off, Discard leaves without saving', async () => {
    const { saves } = setup({ autoSave: false });
    await edit();
    act(() => navigate('/graph'));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(window.location.hash).toBe('#/graph');
    expect(saves).toHaveLength(0);
  });

  it('renames through a dialog with link updates and opens the renamed note', async () => {
    const renames: unknown[] = [];
    setup({
      handlers: {
        'docs.rename': (p) => {
          renames.push(p);
          return { doc: { ...detail(), id: 'n2', relPath: 'notes/Pomodoro.md', title: 'Pomodoro' }, updatedFiles: 1, updatedLinks: 2, linksSkipped: null };
        },
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    const dialog = screen.getByTestId('rename-dialog');
    expect(dialog).toHaveTextContent('(1 linking note)');
    const input = screen.getByLabelText('New name');
    expect(input).toHaveValue('Pomodoro Technique');
    await userEvent.clear(input);
    await userEvent.type(input, 'Pomodoro{Enter}');
    await waitFor(() => expect(renames).toEqual([{ id: 'n1', newName: 'Pomodoro', updateLinks: true }]));
    await waitFor(() => expect(window.location.hash).toBe('#/notes/n2'));
    expect(useAppStore.getState().toasts.map((t) => t.message)).toContain('Renamed to “Pomodoro.md” — updated 2 link(s) in 1 note(s)');
  });

  it('moves the note to the Recycle Bin after confirmation', async () => {
    const trashed: unknown[] = [];
    setup({ handlers: { 'docs.trash': (p) => void trashed.push(p) } });
    await userEvent.click(await screen.findByRole('button', { name: 'Move to Recycle Bin' }));
    const dialog = screen.getByTestId('trash-dialog');
    expect(dialog).toHaveTextContent('1 note(s) link here');
    expect(trashed).toEqual([]);
    await userEvent.click(screen.getAllByRole('button', { name: /Move to Recycle Bin/ }).at(-1) as HTMLElement);
    await waitFor(() => expect(trashed).toEqual([{ id: 'n1' }]));
    expect(window.location.hash).toBe('#/notes');
  });
});
