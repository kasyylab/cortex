import { describe, expect, it, vi } from 'vitest';
import { CortexError } from '../../src/domain/errors';
import { createDispatcher, type IpcHandlers } from '../../src/main/ipc/dispatcher';

function handlers(overrides: Partial<IpcHandlers>): IpcHandlers {
  return new Proxy(overrides as IpcHandlers, {
    get(target, prop: string) {
      const h = (target as Record<string, unknown>)[prop];
      if (h) return h;
      throw new Error(`unexpected handler ${prop}`);
    },
  });
}

const trusted = { senderId: 1, senderUrl: 'file:///app/out/renderer/index.html' };

describe('IPC dispatcher', () => {
  it('rejects untrusted senders before validating or running handlers', async () => {
    const spy = vi.fn();
    const dispatch = createDispatcher(handlers({ 'docs.get': spy }), { isTrustedSender: (u) => u?.startsWith('file:///app/') ?? false });
    const res = await dispatch('docs.get', { senderId: 2, senderUrl: 'https://evil.example' }, { id: 'x' });
    expect(res).toEqual({ ok: false, error: { code: 'FORBIDDEN', message: 'Untrusted IPC sender' } });
    expect(spy).not.toHaveBeenCalled();
  });

  it('returns VALIDATION errors with field paths', async () => {
    const dispatch = createDispatcher(handlers({}), { isTrustedSender: () => true });
    const res = await dispatch('search.query', trusted, { query: 'x', limit: 'many' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('VALIDATION');
      expect(res.error.message).toContain('limit');
    }
  });

  it('passes parsed payloads (with defaults) to handlers and wraps results', async () => {
    const handler = vi.fn((p: { limit: number }) => Promise.resolve({ received: p.limit }));
    const dispatch = createDispatcher(handlers({ 'docs.list': handler as unknown as IpcHandlers['docs.list'] }), { isTrustedSender: () => true });
    const res = await dispatch('docs.list', trusted, {});
    expect(handler).toHaveBeenCalledWith({ limit: 500 }, { senderId: 1 });
    expect(res).toEqual({ ok: true, data: { received: 500 } });
  });

  it('maps CortexError codes and redacts secrets from messages', async () => {
    const dispatch = createDispatcher(
      handlers({
        'docs.get': () => Promise.reject(new CortexError('PATH_OUTSIDE_ROOT', 'Path is outside approved roots')),
        'settings.testProvider': () => Promise.reject(new Error('401 for key sk-abcdef1234567890 with Bearer sk-abcdef1234567890')),
      }),
      { isTrustedSender: () => true },
    );
    expect(await dispatch('docs.get', trusted, { id: 'a' })).toEqual({ ok: false, error: { code: 'PATH_OUTSIDE_ROOT', message: 'Path is outside approved roots' } });
    const res = await dispatch('settings.testProvider', trusted, { target: 'llm' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('INTERNAL');
      expect(res.error.message).not.toContain('1234567890');
    }
  });
});
