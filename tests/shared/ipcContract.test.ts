import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS, isIpcChannel, parseRequest } from '../../src/shared/ipc/contract';

describe('IPC contract validation', () => {
  it('rejects unknown channels', () => {
    expect(isIpcChannel('fs.readAnything')).toBe(false);
    expect(isIpcChannel('__proto__')).toBe(false);
    expect(isIpcChannel('search.query')).toBe(true);
    expect(IPC_CHANNELS.length).toBeGreaterThan(30);
  });

  it('applies defaults and strips nothing silently (strict objects)', () => {
    const parsed = parseRequest('search.query', { query: 'hello' });
    expect(parsed).toEqual({ query: 'hello', mode: 'hybrid', filters: {}, limit: 20, prefix: false });
    expect(() => parseRequest('search.query', { query: 'x', evil: true })).toThrow();
    expect(() => parseRequest('search.query', { query: 'x', filters: { sql: '1=1' } })).toThrow();
  });

  it('validates types and bounds', () => {
    expect(() => parseRequest('search.query', { query: 42 })).toThrow();
    expect(() => parseRequest('search.query', { query: 'x', limit: 10_000 })).toThrow();
    expect(() => parseRequest('docs.get', { id: '' })).toThrow();
    expect(() => parseRequest('docs.get', undefined)).toThrow();
    expect(() => parseRequest('chat.send', { conversationId: 'c', text: '   ', strict: true })).toThrow();
    expect(parseRequest('chat.send', { conversationId: 'c', text: ' hi ', strict: true }).text).toBe('hi');
    expect(parseRequest('app.getInfo', undefined)).toBeUndefined();
    expect(() => parseRequest('app.getInfo', { anything: 1 })).toThrow();
  });

  it('validates settings patches (URLs, shortcut format)', () => {
    expect(() => parseRequest('settings.update', { llm: { ollamaBaseUrl: 'file:///etc/passwd' } })).toThrow();
    expect(() => parseRequest('settings.update', { shortcut: 'Ctrl+Shift+Space; rm -rf' })).toThrow();
    expect(parseRequest('settings.update', { shortcut: 'Control+Shift+Space', llm: { provider: 'ollama', ollamaBaseUrl: 'http://127.0.0.1:11434' } })).toBeTruthy();
  });
});
