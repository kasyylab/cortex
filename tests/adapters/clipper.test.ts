import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clipUrl, clippingToMarkdown, extractArticle } from '../../src/adapters/web/clipper';
import { resolveSafeTarget, safeFetch, defaultIpPolicy, type Resolver } from '../../src/adapters/web/safeFetch';
import { isCortexError } from '../../src/domain/errors';

const ARTICLE = `<!doctype html><html><head><title>Deep Work Notes</title></head><body>
<nav>Home | About</nav>
<article><h1>Deep Work Notes</h1><p class="byline">By Ana Popescu</p>
${Array.from({ length: 6 }, (_, i) => `<p>Paragraph ${i}: deep work means focusing without distraction on a cognitively demanding task, which pushes your abilities to their limit. <a href="/related/${i}">related</a></p>`).join('\n')}
<pre><code>const focus = true;</code></pre><img src="/img/a.png" alt="diagram"><a href="javascript:alert(1)">bad</a>
</article><footer>Copyright</footer></body></html>`;

let server: http.Server;
let port = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/article') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(ARTICLE);
    } else if (req.url === '/redirect-private') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    } else if (req.url === '/redirect-ok') {
      res.writeHead(301, { location: '/article' });
      res.end();
    } else if (req.url === '/loop') {
      res.writeHead(302, { location: '/loop' });
      res.end();
    } else if (req.url === '/huge') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('x'.repeat(2 * 1024 * 1024));
    } else if (req.url === '/binary') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end('abc');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** Test policy: pretend only our loopback test server is "public"; everything else uses the real policy. */
const testPolicy = (ip: string) => (ip === '127.0.0.1' ? { allowed: true, reason: 'test server' } : defaultIpPolicy(ip));
const resolver: Resolver = (host) => {
  const table: Record<string, string[]> = { 'test.local': ['127.0.0.1'], 'mixed.example': ['93.184.216.34', '10.0.0.5'], 'rebind.example': ['192.168.0.10'] };
  const addrs = table[host];
  return addrs ? Promise.resolve(addrs.map((address) => ({ address, family: 4 as const }))) : Promise.reject(new Error('NXDOMAIN'));
};

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (err) {
    return isCortexError(err) ? err.code : String(err);
  }
}

describe('SSRF guard', () => {
  it.each([
    'http://127.0.0.1/',
    'http://localhost:8080/',
    'http://app.localhost/',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/',
    'http://0x7f.1/',
    'http://2130706433/',
    'http://[::ffff:127.0.0.1]/',
    'file:///etc/passwd',
    'ftp://example.com/',
    'http://user:pass@example.com/',
    'javascript:alert(1)',
    'not a url',
  ])('blocks %s with the default policy', async (url) => {
    expect(await code(resolveSafeTarget(url, resolver, defaultIpPolicy))).toBe('URL_BLOCKED');
  });

  it('blocks hosts whose DNS answer contains any private address', async () => {
    expect(await code(resolveSafeTarget('https://mixed.example/', resolver, defaultIpPolicy))).toBe('URL_BLOCKED');
    expect(await code(resolveSafeTarget('https://rebind.example/', resolver, defaultIpPolicy))).toBe('URL_BLOCKED');
    expect(await code(resolveSafeTarget('https://nx.example/', resolver, defaultIpPolicy))).toBe('FETCH_FAILED');
  });

  it('re-validates redirects and refuses to follow into private ranges', async () => {
    expect(await code(safeFetch(`http://test.local:${port}/redirect-private`, { resolver, isAllowedIp: testPolicy }))).toBe('URL_BLOCKED');
    expect(await code(safeFetch(`http://test.local:${port}/loop`, { resolver, isAllowedIp: testPolicy, maxRedirects: 3 }))).toBe('FETCH_FAILED');
  });

  it('enforces size and content-type limits', async () => {
    expect(await code(safeFetch(`http://test.local:${port}/huge`, { resolver, isAllowedIp: testPolicy, maxBytes: 1024 * 1024 }))).toBe('FETCH_FAILED');
    expect(await code(safeFetch(`http://test.local:${port}/binary`, { resolver, isAllowedIp: testPolicy }))).toBe('FETCH_FAILED');
  });
});

describe('Web clipper', () => {
  it('extracts the article, absolutizes links, drops scripts, and builds frontmatter', async () => {
    const article = await clipUrl(`http://test.local:${port}/redirect-ok`, { resolver, isAllowedIp: testPolicy });
    expect(article.url).toBe(`http://test.local:${port}/article`);
    expect(article.title).toBe('Deep Work Notes');
    expect(article.markdown).toContain('deep work means focusing');
    expect(article.markdown).toContain(`(http://test.local:${port}/related/0)`);
    expect(article.markdown).not.toContain('javascript:');
    expect(article.markdown).not.toContain('Copyright');
    const md = clippingToMarkdown(article, new Date('2026-01-02T03:04:05Z'));
    expect(md).toMatch(/^---\ntitle: Deep Work Notes\nsource: http:\/\/test\.local:\d+\/article\ncaptured: 2026-01-02T03:04:05.000Z\ntags:\n {2}- clipping\n/);
    expect(md).toContain('# Deep Work Notes');
  });

  it('escapes hostile titles in YAML frontmatter', () => {
    const a = extractArticle(`<html><head><title>x</title></head><body><article><h1>t</h1><p>${'word '.repeat(80)}</p></article></body></html>`, 'https://example.com/a');
    const md = clippingToMarkdown({ ...a, title: 'Evil: "quote"\n---\ninjected: true' }, new Date(0));
    const frontmatter = md.split('\n---\n')[0] ?? '';
    expect(frontmatter).not.toMatch(/^injected: true$/m);
  });
});
