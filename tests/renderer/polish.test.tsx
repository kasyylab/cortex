import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ConversationDetail, MessageDto, SettingsPatch } from '../../src/shared/schemas';
import { SourceInspector, splitPassage } from '../../src/renderer/src/components/SourceInspector';
import { MarkdownPreview } from '../../src/renderer/src/components/markdown/MarkdownPreview';
import { parseHash } from '../../src/renderer/src/lib/router';
import { useAppStore } from '../../src/renderer/src/lib/store';
import { ChatView } from '../../src/renderer/src/views/ChatView';
import { SearchView } from '../../src/renderer/src/views/SearchView';
import { SettingsView } from '../../src/renderer/src/views/SettingsView';
import { parseAssetUrl } from '../../src/shared/assetUrl';
import { installFakeApi } from './fakeApi';
import { chunkDetail, doc, settings } from './fixtures';

beforeEach(() => {
  act(() => {
    useAppStore.setState({ settings: settings(), toasts: [], docsVersion: 0 });
  });
});

describe('SearchView tag filter from /search?tag= (bug 5)', () => {
  it('pre-selects the tag and lists every note carrying it, including frontmatter-only tags', async () => {
    const api = installFakeApi({
      'roots.list': () => [],
      'docs.suggest': () => ({ notes: [], tags: [{ tag: 'focus', count: 2 }] }),
      'docs.list': (p) => (p.tag === 'project-x' ? [doc({ id: 'fm', title: 'Frontmatter Only', tags: ['project-x'] })] : []),
    });
    render(<SearchView route={parseHash('#/search?tag=project-x')} />);
    expect(screen.getByLabelText('Tag filter')).toHaveValue('project-x');
    const item = await screen.findByTestId('tagged-note');
    expect(item).toHaveTextContent('Frontmatter Only');
    expect(api.calls.find((c) => c.channel === 'docs.list')?.payload).toEqual({ tag: 'project-x', limit: 500 });
    expect(api.calls.some((c) => c.channel === 'search.query')).toBe(false);
    await userEvent.click(item);
    expect(window.location.hash).toBe('#/notes/fm');
  });

  it('applies the tag as a search filter once a query is typed', async () => {
    const api = installFakeApi({
      'roots.list': () => [],
      'docs.suggest': () => ({ notes: [], tags: [] }),
      'docs.list': () => [],
      'search.query': (p) => ({ query: p.query, mode: 'hybrid', results: [], lexicalCount: 0, vectorCount: 0, tookMs: 1, ftsQuery: null, vectorError: null }),
    });
    render(<SearchView route={parseHash('#/search?tag=focus')} />);
    await userEvent.type(screen.getByTestId('search-input'), 'timer');
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'search.query')?.payload).toMatchObject({ query: 'timer', filters: { tags: ['focus'] } }));
  });
});

describe('Source Inspector page ranges (bug 4)', () => {
  const pdfChunk = (pageText: string, pageTextStart: number | null) =>
    chunkDetail({
      chunk: { id: 'p', docId: 'pdf', ordinal: 0, text: 'end of page one. Start of page two', headingPath: 'Primer > Page 1', charStart: 10, charEnd: 44, pageStart: 1, pageEnd: 2, lineStart: 1, lineEnd: 3 },
      doc: doc({ id: 'pdf', title: 'Primer', fileType: 'pdf' }),
      sourceText: 'Page one: end of page one. Start of page two continues.',
      pageText,
      pageTextStart,
    });

  it('shows the full page range and places the passage by offset', async () => {
    installFakeApi({ 'chunks.get': () => pdfChunk('Page one: end of page one. Start of page two continues.', 0) });
    render(<SourceInspector chunkId="p" onClose={() => undefined} />);
    expect(await screen.findByTestId('inspector-location')).toHaveTextContent('Page 1–2');
    expect(screen.getByTestId('inspector-passage')).toHaveTextContent('end of page one. Start of page two');
    expect(screen.getByTestId('source-inspector')).toHaveTextContent('Page one: end of page one. Start of page two continues.');
  });

  it('falls back to the source text instead of duplicating the page when the passage is not found', () => {
    const split = splitPassage(pdfChunk('Completely different extracted text.', 0), 1600);
    expect(split).toEqual({ before: 'Page one: ', passage: 'end of page one. Start of page two', after: ' continues.', clippedBefore: false, clippedAfter: false });
    const stale = splitPassage({ ...pdfChunk('unrelated', null), sourceText: 'also unrelated' }, 1600);
    expect(stale).toEqual({ before: '', passage: 'end of page one. Start of page two', after: '', clippedBefore: false, clippedAfter: false });
  });
});

describe('Markdown preview local images', () => {
  it('routes relative images and ![[embeds]] through cortex-asset:// and leaves remote images alone', () => {
    const { container } = render(<MarkdownPreview docId="doc-1" source={'![diagram](img/a%20b.png)\n\n![[cortex-logo.png|Logo]]\n\n![remote](https://example.com/x.png)'} />);
    const locals = screen.getAllByTestId('local-image');
    expect(locals.map((i) => parseAssetUrl(i.getAttribute('src') ?? ''))).toEqual([
      { docId: 'doc-1', src: 'img/a%20b.png' },
      { docId: 'doc-1', src: 'cortex-logo.png' },
    ]);
    expect(locals[1]).toHaveAttribute('alt', 'Logo');
    expect(container.querySelector('img[src="https://example.com/x.png"]')).not.toBeNull();
    expect(container.querySelector('img[src^="file:"]')).toBeNull();
  });

  it('does not load local images when the note is unknown', () => {
    render(<MarkdownPreview source="![x](a.png)" />);
    expect(screen.queryByTestId('local-image')).toBeNull();
    expect(screen.getByText('image: x')).toBeInTheDocument();
  });
});

describe('ChatView answer actions', () => {
  const answer: MessageDto = {
    id: 'a1',
    conversationId: 'c1',
    role: 'assistant',
    content: 'RRF fuses ranks [1].',
    status: 'complete',
    citations: [{ index: 1, chunkId: 'k', docId: 'd', title: 'Reciprocal Rank Fusion', headingPath: 'Reciprocal Rank Fusion', pageStart: null, lineStart: 1, snippet: 's' }],
    trace: null,
    createdAt: 2,
  };
  const conversation: ConversationDetail = {
    id: 'c1',
    title: 'RRF',
    scope: { kind: 'all', rootIds: [], tags: [], docIds: [] },
    createdAt: 0,
    updatedAt: 0,
    messageCount: 2,
    messages: [{ ...answer, id: 'u1', role: 'user', content: 'What is RRF?', citations: [], createdAt: 1 }, answer],
  };

  it('copies Markdown with sources, saves as a note, and regenerates the latest answer', async () => {
    const api = installFakeApi({
      'chat.list': () => [],
      'chat.get': () => conversation,
      'clipboard.writeText': () => undefined,
      'chat.saveAsNote': () => doc({ id: 'saved', title: 'What is RRF' }),
      'chat.regenerate': () => ({ streamId: 's2', assistantMessageId: 'a2' }),
    });
    render(<ChatView route={parseHash('#/chat/c1')} />);
    const actions = await screen.findByTestId('message-actions');
    await userEvent.click(within(actions).getByText('Copy'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'clipboard.writeText')?.payload).toEqual({ text: 'RRF fuses ranks [1].\n\n**Sources**\n\n[1]: Reciprocal Rank Fusion\n' }));

    await userEvent.click(within(actions).getByText('Save as note'));
    await waitFor(() => expect(useAppStore.getState().toasts.map((t) => t.message)).toContain('Saved “What is RRF” to your Inbox'));
    expect(api.calls.find((c) => c.channel === 'chat.saveAsNote')?.payload).toEqual({ messageId: 'a1' });

    await userEvent.click(within(actions).getByText('Regenerate'));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'chat.regenerate')?.payload).toEqual({ messageId: 'a1', strict: true }));
    await waitFor(() => expect(screen.queryByText('RRF fuses ranks')).toBeNull());
    act(() => {
      api.emit('chat.stream', { type: 'token', streamId: 's2', messageId: 'a2', token: 'Fresh answer ' });
      api.emit('chat.stream', { type: 'done', streamId: 's2', messageId: 'a2', message: { ...answer, id: 'a2', content: 'Fresh answer [1].' } });
    });
    expect(await screen.findByText(/Fresh answer/)).toBeInTheDocument();
    expect(screen.getAllByTestId('message-assistant')).toHaveLength(1);
  });
});

describe('SettingsView editor and chat options', () => {
  it('toggles auto-save, changes its delay, and sets the per-document chunk cap', async () => {
    const patches: SettingsPatch[] = [];
    installFakeApi({ 'roots.list': () => [], 'settings.update': (p) => (patches.push(p), settings({ editor: { autoSave: false, autoSaveDelayMs: 2500 } })) });
    render(<SettingsView />);
    await userEvent.click(screen.getByLabelText('Auto-save'));
    expect(screen.getByLabelText('Auto-save delay in seconds')).toBeDisabled();
    await userEvent.click(screen.getByLabelText('Auto-save'));
    const delay = screen.getByLabelText('Auto-save delay in seconds');
    await userEvent.clear(delay);
    await userEvent.type(delay, '2.5');
    await userEvent.click(screen.getByLabelText('Auto-save'));
    const cap = screen.getByLabelText('Max chunks per document');
    await userEvent.clear(cap);
    await userEvent.type(cap, '3');
    await userEvent.click(screen.getByTestId('save-settings'));
    await waitFor(() => expect(patches).toEqual([{ chat: { maxChunksPerDoc: 3 }, editor: { autoSave: false, autoSaveDelayMs: 2500 } }]));
  });
});
