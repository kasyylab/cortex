import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from '../../src/renderer/src/components/CommandPalette';
import { installFakeApi } from './fakeApi';
import { doc, hit } from './fixtures';

beforeEach(() => {
  window.location.hash = '#/search';
});

describe('CommandPalette', () => {
  it('shows notes and hybrid search hits and opens the selected hit with the keyboard', async () => {
    const api = installFakeApi({
      'docs.list': () => [doc({ id: 'n1', title: 'Forgetting Curve' })],
      'search.query': () => ({ query: 'forg', mode: 'hybrid', results: [hit({ chunkId: 'c9', docId: 'd9' })], lexicalCount: 1, vectorCount: 1, tookMs: 2, ftsQuery: '"forg"*', vectorError: null }),
    });
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} />);
    const input = screen.getByLabelText('Command palette input');
    await userEvent.type(input, 'forg');
    await screen.findByText('Search results');
    expect(screen.getByText('forgetting')).toHaveProperty('tagName', 'MARK');
    const searchCall = api.calls.find((c) => c.channel === 'search.query');
    expect(searchCall?.payload).toMatchObject({ query: 'forg', mode: 'hybrid', prefix: true });

    // Move to the last option (the search hit) and run it.
    const options = screen.getAllByRole('option');
    for (let i = 0; i < options.length - 1; i++) await userEvent.keyboard('{ArrowDown}');
    expect(screen.getAllByRole('option').at(-1)).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{Enter}');
    expect(onClose).toHaveBeenCalled();
    await waitFor(() => expect(window.location.hash).toBe('#/notes/d9?chunk=c9'));
  });

  it('offers Ask AI, create note, and clip actions based on the input', async () => {
    const api = installFakeApi({
      'docs.list': () => [],
      'search.query': () => ({ query: '', mode: 'hybrid', results: [], lexicalCount: 0, vectorCount: 0, tookMs: 0, ftsQuery: null, vectorError: null }),
      'clip.url': () => doc({ id: 'clipped', title: 'An Article' }),
    });
    const onClose = vi.fn();
    const { rerender } = render(<CommandPalette open onClose={onClose} />);
    await userEvent.type(screen.getByLabelText('Command palette input'), 'what is rrf');
    expect(await screen.findByText('Ask AI: “what is rrf”')).toBeInTheDocument();
    expect(screen.getByText('Create note “what is rrf”')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Ask AI: “what is rrf”'));
    await waitFor(() => expect(window.location.hash).toBe('#/chat?ask=what%20is%20rrf'));

    rerender(<CommandPalette open={false} onClose={onClose} />);
    rerender(<CommandPalette open onClose={onClose} />);
    const input = screen.getByLabelText('Command palette input');
    await userEvent.clear(input);
    await userEvent.type(input, 'https://example.com/post');
    await userEvent.click(await screen.findByText('Clip web page: https://example.com/post'));
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'clip.url')).toBe(true));
    await waitFor(() => expect(window.location.hash).toBe('#/notes/clipped'));
  });

  it('closes on Escape and renders nothing when closed', async () => {
    installFakeApi({ 'docs.list': () => [] });
    const onClose = vi.fn();
    const { rerender } = render(<CommandPalette open onClose={onClose} />);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
    rerender(<CommandPalette open={false} onClose={onClose} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
