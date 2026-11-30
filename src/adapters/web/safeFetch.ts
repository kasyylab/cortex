import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { CortexError } from '../../domain/errors';
import { classifyIp, parseIPv4, parseIPv6 } from '../../domain/net/ip';

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface SafeFetchOptions {
  resolver?: Resolver;
  /** Policy for resolved IPs; defaults to "globally routable only". */
  isAllowedIp?: (ip: string) => { allowed: boolean; reason: string };
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  userAgent?: string;
  acceptTypes?: readonly string[];
}

export interface SafeFetchResult {
  url: string;
  status: number;
  contentType: string;
  body: string;
  redirects: string[];
}

export const defaultResolver: Resolver = async (hostname) => {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

export function defaultIpPolicy(ip: string): { allowed: boolean; reason: string } {
  const c = classifyIp(ip);
  return { allowed: c.public, reason: c.reason };
}

/** Validates scheme/credentials/host and resolves to an allowed, pinned IP address. */
export async function resolveSafeTarget(rawUrl: string, resolver: Resolver, policy: (ip: string) => { allowed: boolean; reason: string }): Promise<{ url: URL; address: ResolvedAddress }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new CortexError('URL_BLOCKED', 'Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new CortexError('URL_BLOCKED', `Only http and https URLs can be clipped (got ${url.protocol})`);
  if (url.username || url.password) throw new CortexError('URL_BLOCKED', 'URLs with embedded credentials are not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === '' || /^localhost$/i.test(host) || /\.localhost$/i.test(host)) throw new CortexError('URL_BLOCKED', 'Local hosts are not allowed');
  let addresses: ResolvedAddress[];
  if (parseIPv4(host)) addresses = [{ address: host, family: 4 }];
  else if (parseIPv6(host)) addresses = [{ address: host, family: 6 }];
  else {
    try {
      addresses = await resolver(host);
    } catch (err) {
      throw new CortexError('FETCH_FAILED', `DNS lookup failed for ${host}`, { cause: err });
    }
  }
  if (addresses.length === 0) throw new CortexError('FETCH_FAILED', `No addresses for ${host}`);
  // Every address must be allowed: otherwise an attacker could mix public and private records.
  for (const a of addresses) {
    const verdict = policy(a.address);
    if (!verdict.allowed) throw new CortexError('URL_BLOCKED', `Blocked ${host} → ${a.address} (${verdict.reason})`);
  }
  return { url, address: addresses[0] as ResolvedAddress };
}

function pinnedLookup(address: ResolvedAddress): LookupFunction {
  return ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options.all) callback(null, [{ address: address.address, family: address.family }]);
    else callback(null, address.address, address.family);
  }) as unknown as LookupFunction;
}

/**
 * SSRF-safe HTTP GET: DNS is resolved and validated up front, the socket is pinned to the validated
 * IP (no DNS rebinding), each redirect hop is re-validated, and size/time are capped.
 */
export async function safeFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const resolver = opts.resolver ?? defaultResolver;
  const policy = opts.isAllowedIp ?? defaultIpPolicy;
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxRedirects = opts.maxRedirects ?? 5;
  const accept = opts.acceptTypes ?? ['text/html', 'application/xhtml+xml', 'text/plain'];
  const redirects: string[] = [];
  const deadline = Date.now() + timeoutMs;
  let current = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url, address } = await resolveSafeTarget(current, resolver, policy);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new CortexError('FETCH_FAILED', 'Timed out');
    const res = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const mod = url.protocol === 'https:' ? https : http;
      const req = mod.request(
        url,
        {
          method: 'GET',
          lookup: pinnedLookup(address),
          headers: { 'User-Agent': opts.userAgent ?? 'Cortex/1.0 (+local web clipper)', Accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8', 'Accept-Encoding': 'identity' },
          timeout: remaining,
        },
        (response) => {
          const status = response.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            response.resume();
            resolve({ status, headers: response.headers, body: Buffer.alloc(0) });
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
              req.destroy(new CortexError('FETCH_FAILED', `Response exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`));
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => resolve({ status, headers: response.headers, body: Buffer.concat(chunks) }));
          response.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new CortexError('FETCH_FAILED', 'Timed out')));
      req.on('error', (err) => reject(err instanceof CortexError ? err : new CortexError('FETCH_FAILED', `Request failed: ${err.message}`, { cause: err })));
      req.end();
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.location;
      if (!location) throw new CortexError('FETCH_FAILED', `Redirect ${res.status} without Location`);
      current = new URL(location, url).toString();
      redirects.push(current);
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new CortexError('FETCH_FAILED', `HTTP ${res.status} for ${url.toString()}`);
    const contentType = String(res.headers['content-type'] ?? 'text/html');
    const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (!accept.includes(mime)) throw new CortexError('FETCH_FAILED', `Unsupported content type: ${mime || 'unknown'}`);
    const charset = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim().replace(/["']/g, '') ?? 'utf-8';
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(charset);
    } catch {
      decoder = new TextDecoder('utf-8');
    }
    return { url: url.toString(), status: res.status, contentType: mime, body: decoder.decode(res.body), redirects };
  }
  throw new CortexError('FETCH_FAILED', `Too many redirects (>${maxRedirects})`);
}
