import { CortexError } from '../../domain/errors';

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function combineSignals(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function errorBody(res: Response): Promise<string> {
  try {
    const text = await res.text();
    try {
      const json = JSON.parse(text) as { error?: string | { message?: string } };
      if (typeof json.error === 'string') return json.error;
      if (json.error?.message) return json.error.message;
    } catch {
      // not JSON
    }
    return text.slice(0, 300);
  } catch {
    return '';
  }
}

function mapFetchError(err: unknown, url: string, signal?: AbortSignal): CortexError {
  if (signal?.aborted) return new CortexError('ABORTED', 'Request aborted');
  if (err instanceof DOMException && err.name === 'TimeoutError') return new CortexError('PROVIDER_ERROR', `Timed out calling ${url}`);
  const cause = (err as { cause?: { code?: string } }).cause?.code;
  if (cause === 'ECONNREFUSED') return new CortexError('PROVIDER_ERROR', `Connection refused at ${new URL(url).origin} — is the server running?`);
  return new CortexError('PROVIDER_ERROR', `Request to ${new URL(url).origin} failed: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
}

export async function requestJson<T>(url: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: combineSignals(init.timeoutMs ?? 60_000, init.signal),
    });
  } catch (err) {
    throw mapFetchError(err, url, init.signal);
  }
  if (!res.ok) throw new CortexError('PROVIDER_ERROR', `HTTP ${res.status} from ${new URL(url).origin}: ${await errorBody(res)}`);
  try {
    return (await res.json()) as T;
  } catch (err) {
    throw new CortexError('PROVIDER_ERROR', `Invalid JSON from ${new URL(url).origin}`, { cause: err });
  }
}

/** Streams response body lines (NDJSON or SSE). */
export async function* streamLines(url: string, init: { body: unknown; headers?: Record<string, string>; signal: AbortSignal; timeoutMs?: number }): AsyncGenerator<string> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...init.headers },
      body: JSON.stringify(init.body),
      // The timeout only bounds connection + first byte; streaming continues until done/abort.
      signal: combineSignals(init.timeoutMs ?? 120_000, init.signal),
    });
  } catch (err) {
    throw mapFetchError(err, url, init.signal);
  }
  if (!res.ok || !res.body) throw new CortexError('PROVIDER_ERROR', `HTTP ${res.status} from ${new URL(url).origin}: ${await errorBody(res)}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (init.signal.aborted) return;
        throw mapFetchError(err, url, init.signal);
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        if (line.trim() !== '') yield line;
        nl = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() !== '') yield buffer;
  } finally {
    reader.releaseLock();
    if (init.signal.aborted) await res.body.cancel().catch(() => undefined);
  }
}
