import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SourceInspector } from '../../src/renderer/src/components/SourceInspector';
import { MarkdownPreview } from '../../src/renderer/src/components/markdown/MarkdownPreview';
import { installFakeApi } from './fakeApi';
import { chunkDetail, doc } from './fixtures';

describe('Citation Source Inspector', () => {
  it('highlights the exact cited passage with heading path and line range', async () => {
    const api = installFakeApi({ 'chunks.get': () => chunkDetail(), 'docs.reveal': () => undefined });
    render(<SourceInspector chunkId="chunk-1" index={2} onClose={() => undefined} />);
    const passage = await screen.findByTestId('inspector-passage');
    expect(passage.tagName).toBe('MARK');
    expect(passage).toHaveTextContent('Ebbinghaus measured memory decay in 1885.');
    expect(screen.getByTestId('inspector-title')).toHaveTextContent('Forgetting Curve');
    expect(screen.getByTestId('inspector-location')).toHaveTextContent('Lines 5–5');
    expect(screen.getByText('Forgetting Curve > The model')).toBeInTheDocument();
    expect(screen.getByText('[2]')).toBeInTheDocument();
    // Surrounding context is shown but not highlighted.
    expect(screen.getByTestId('source-inspector')).toHaveTextContent('Intro paragraph.');
    await userEvent.click(screen.getByText('Reveal'));
    expect(api.calls.find((c) => c.channel === 'docs.reveal')?.payload).toEqual({ id: 'doc-2' });
    await userEvent.click(screen.getByText('Open note'));
    expect(window.location.hash).toBe('#/notes/doc-2?chunk=chunk-1');
  });

  it('shows the PDF page for page-cited chunks', async () => {
    installFakeApi({
      'chunks.get': () =>
        chunkDetail({
          chunk: { id: 'p', docId: 'pdf', ordinal: 3, text: 'Reciprocal rank fusion combines ranked lists.', headingPath: 'Primer > Page 3', charStart: 100, charEnd: 145, pageStart: 3, pageEnd: 3, lineStart: 4, lineEnd: 4 },
          doc: doc({ id: 'pdf', title: 'Primer', fileType: 'pdf', relPath: 'papers/primer.pdf' }),
          pageText: 'Section 3. Reciprocal rank fusion combines ranked lists. More text.',
        }),
    });
    render(<SourceInspector chunkId="p" onClose={() => undefined} />);
    expect(await screen.findByTestId('inspector-location')).toHaveTextContent('Page 3');
    expect(screen.getByTestId('inspector-passage')).toHaveTextContent('Reciprocal rank fusion combines ranked lists.');
    expect(screen.getByTestId('source-inspector')).toHaveTextContent('Section 3.');
  });

  it('reports chunks that no longer exist', async () => {
    installFakeApi({ 'chunks.get': () => Promise.reject(new Error('This source passage no longer exists')) });
    const onClose = vi.fn();
    render(<SourceInspector chunkId="gone" onClose={onClose} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer exists');
    await userEvent.click(screen.getByLabelText('Close inspector'));
    expect(onClose).toHaveBeenCalled();
  });

  it('renders inline citations as buttons that open the inspector, ignoring unknown numbers', async () => {
    const onCitation = vi.fn();
    render(<MarkdownPreview source="RRF fuses ranks [1]. Unknown [7]. See [[Hybrid Search|hybrid]]." citations validCitations={new Set([1])} onCitation={onCitation} />);
    await userEvent.click(screen.getByTestId('citation-1'));
    expect(onCitation).toHaveBeenCalledWith(1);
    expect(screen.queryByTestId('citation-7')).toBeNull();
    expect(screen.getByText('[7]')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'hybrid' })).toBeInTheDocument());
  });
});
