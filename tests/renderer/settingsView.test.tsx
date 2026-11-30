import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PublicSettings, SettingsPatch } from '../../src/shared/schemas';
import { useAppStore } from '../../src/renderer/src/lib/store';
import { SettingsView } from '../../src/renderer/src/views/SettingsView';
import { installFakeApi } from './fakeApi';
import { settings } from './fixtures';

const roots = [
  { id: 'inbox', path: '/data/Inbox', label: 'Inbox', kind: 'inbox' as const, addedAt: 0, documentCount: 1 },
  { id: 'r1', path: '/home/ana/Notes', label: 'Notes', kind: 'user' as const, addedAt: 1, documentCount: 42 },
];

function setup(initial: PublicSettings = settings()) {
  let current = initial;
  const patches: SettingsPatch[] = [];
  const api = installFakeApi({
    'roots.list': () => roots,
    'roots.remove': () => undefined,
    'settings.update': (patch) => {
      patches.push(patch);
      const llm = patch.llm ?? {};
      const key = llm.apiKey;
      current = {
        ...current,
        llm: {
          ...current.llm,
          ...(llm.provider ? { provider: llm.provider } : {}),
          ...(llm.chatModel ? { chatModel: llm.chatModel } : {}),
          ...(key !== undefined ? { hasApiKey: key !== '', apiKeyMasked: key ? `${key.slice(0, 3)}…${key.slice(-4)}` : null } : {}),
        },
        rrf: { ...current.rrf, ...(patch.rrf ?? {}) },
      };
      return current;
    },
    'providers.detectOllama': () => ({ running: true, baseUrl: 'http://127.0.0.1:11434', models: ['llama3.2:3b', 'qwen2.5:7b'], error: null }),
  });
  act(() => {
    useAppStore.setState({ settings: initial, info: null, toasts: [] });
  });
  render(<SettingsView />);
  return { api, patches };
}

beforeEach(() => {
  useAppStore.setState({ settings: null, toasts: [] });
});

describe('SettingsView', () => {
  it('stores an API key through settings.update and only ever displays the masked form', async () => {
    const { patches } = setup();
    const save = screen.getByTestId('save-settings');
    expect(save).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Chat model provider'), 'openai');
    // Switching provider swaps in that provider's default model.
    expect(screen.getByLabelText('Chat model model')).toHaveValue('gpt-4o-mini');
    await userEvent.type(screen.getByLabelText('Chat model API key'), 'sk-test-SECRET-9876');
    await userEvent.click(save);
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ llm: { provider: 'openai', chatModel: 'gpt-4o-mini', apiKey: 'sk-test-SECRET-9876' } });
    await screen.findByText('(stored: sk-…9876)');
    expect(screen.getByLabelText('Chat model API key')).toHaveValue('');
    expect(document.body.innerHTML).not.toContain('SECRET');
    expect(useAppStore.getState().settings?.llm.hasApiKey).toBe(true);
  });

  it('detects Ollama models and warns when a save triggers re-indexing', async () => {
    const { api } = setup();
    await userEvent.selectOptions(screen.getByLabelText('Embeddings provider'), 'ollama');
    await userEvent.click(screen.getAllByText('Detect')[0] as HTMLElement);
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'providers.detectOllama')).toBe(true));
    expect(document.querySelector('datalist option[value="llama3.2:3b"]')).not.toBeNull();
    expect(screen.getByText('Saving re-chunks and re-embeds every document.')).toBeInTheDocument();
  });

  it('tunes RRF weights and lists watched folders with removal', async () => {
    const { patches, api } = setup();
    expect(await screen.findByText('/home/ana/Notes · 42 documents')).toBeInTheDocument();
    // The Inbox cannot be removed.
    expect(screen.getAllByRole('button', { name: /Remove/ })).toHaveLength(1);
    const slider = screen.getByLabelText('Lexical weight');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(slider, '1.5');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await userEvent.click(screen.getByTestId('save-settings'));
    await waitFor(() => expect(patches.at(-1)).toEqual({ rrf: { lexical: 1.5 } }));
    await userEvent.click(screen.getByRole('button', { name: /Remove/ }));
    await waitFor(() => expect(api.calls.find((c) => c.channel === 'roots.remove')?.payload).toEqual({ id: 'r1' }));
  });

  it('explains when OS secret storage is unavailable', async () => {
    setup(settings({ secretStorage: { available: false, backend: 'unavailable' }, llm: { ...settings().llm, provider: 'openai' } }));
    expect(await screen.findByText(/OS secure storage is unavailable/)).toBeInTheDocument();
  });
});
