import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultIpPolicy } from '../../src/adapters/web/safeFetch';
import { buildPdf } from '../../scripts/lib/minimalPdf';
import { cleanupTemps, drain, openCortex, tempDir, writeFiles } from '../helpers/env';

afterEach(cleanupTemps);

const SAMPLE = path.resolve(import.meta.dirname, '../../sample_vault');

describe('documents service', () => {
  it('reads, saves (atomically), and re-indexes notes; rejects read-only formats', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'a.md': '---\ntags: [x]\n---\n# A\nold text', 'p.pdf': buildPdf([{ paragraphs: ['first page'] }, { paragraphs: ['second page words'] }], { title: 'P' }) });
    const cortex = await openCortex();
    await cortex.roots.add(vault);
    await drain(cortex);
    const a = cortex.docs.list({ limit: 10 }).find((d) => d.title === 'a');
    const detail = await cortex.docs.get(a?.id ?? '');
    expect(detail.content).toContain('old text');
    expect(detail.editable).toBe(true);
    expect(detail.frontmatter).toEqual({ tags: ['x'] });

    const saved = await cortex.docs.save(detail.id, '# A\nnew text about [[p.pdf]] #fresh');
    expect(saved.tags).toEqual(['fresh']);
    expect(readFileSync(detail.path, 'utf8')).toBe('# A\nnew text about [[p.pdf]] #fresh');
    expect(cortex.store.lexicalSearch('"new"', {}, 5)).toHaveLength(1);
    const pdf = cortex.docs.list({ limit: 10 }).find((d) => d.fileType === 'pdf');
    expect(cortex.graph.backlinks(pdf?.id ?? '').map((b) => b.title)).toEqual(['a']);

    const pdfDetail = await cortex.docs.get(pdf?.id ?? '');
    expect(pdfDetail.editable).toBe(false);
    expect(pdfDetail.pages?.map((p) => p.text)).toEqual(['first page', 'second page words']);
    await expect(cortex.docs.save(pdfDetail.id, 'x')).rejects.toMatchObject({ code: 'VALIDATION' });

    const chunk = cortex.store.chunksForDoc(pdfDetail.id).find((c) => c.pageStart === 2);
    const inspector = await cortex.docs.chunk(chunk?.id ?? '');
    expect(inspector.pageText).toBe('second page words');
    expect(inspector.sourceText.slice(inspector.chunk.charStart, inspector.chunk.charEnd)).toBe(inspector.chunk.text);
    await cortex.close();
  });

  it('creates notes and quick captures in the Inbox without overwriting', async () => {
    const cortex = await openCortex({ now: () => Date.parse('2026-03-04T05:06:07Z') });
    const one = await cortex.docs.create({ title: 'Idea: a/b?' });
    const two = await cortex.docs.create({ title: 'Idea: a/b?' });
    expect(path.basename(one.path)).toBe('Idea a b.md');
    expect(path.basename(two.path)).toBe('Idea a b 2.md');
    expect(path.dirname(one.path)).toBe(cortex.store.listRoots().find((r) => r.kind === 'inbox')?.path);
    const cap = await cortex.docs.quickCapture('Remember to call Ana about Brașov.');
    expect(cap.title).toBe('Quick note 2026-03-04 0506');
    expect(cap.tags).toEqual(['capture']);
    expect(readFileSync(cap.path, 'utf8')).toContain('captured: 2026-03-04T05:06:07.000Z');
    await cortex.close();
  });

  it('imports dropped files: opens files inside roots, copies outside files into the Inbox', async () => {
    const vault = tempDir('vault-');
    const outside = tempDir('outside-');
    writeFiles(vault, { 'inside.md': '# Inside' });
    writeFiles(outside, { 'dropped.md': '# Dropped\ncontent', 'image.png': 'x', 'sub/x.md': '# x' });
    const cortex = await openCortex();
    const root = await cortex.roots.add(vault);
    await drain(cortex);
    const res = await cortex.docs.importPaths([path.join(root.path, 'inside.md'), path.join(outside, 'dropped.md'), path.join(outside, 'image.png'), path.join(outside, 'sub'), path.join(outside, 'nope.md')]);
    expect(res.opened.map((d) => d.title)).toEqual(['inside']);
    expect(res.imported.map((d) => d.title)).toEqual(['dropped']);
    expect(res.imported[0]?.path.startsWith(cortex.inboxDir) || res.imported[0]?.path.includes('Inbox')).toBe(true);
    expect(res.rejected.map((r) => r.reason)).toEqual([expect.stringMatching(/Unsupported/), expect.stringMatching(/Folders/), 'File not found']);
    await cortex.close();
  });

  it('loads the sample vault once into userData', async () => {
    const dataDir = tempDir('data-');
    const cortex = await openCortex({ dataDir });
    const root = await cortex.docs.loadSample(SAMPLE);
    expect(root.path).toBe(path.join(dataDir, 'sample-vault'));
    expect(existsSync(path.join(dataDir, 'sample-vault', 'eval', 'retrieval.jsonl'))).toBe(true);
    expect((await cortex.docs.loadSample(SAMPLE)).id).toBe(root.id);
    await drain(cortex);
    expect(cortex.store.metrics().documents).toBe(22);
    await cortex.close();
  });

  it('refuses to read documents whose path is no longer inside an approved root', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'a.md': '# a' });
    const cortex = await openCortex();
    const root = await cortex.roots.add(vault);
    await drain(cortex);
    const id = cortex.docs.list({ limit: 5 }).find((d) => d.title === 'a')?.id ?? '';
    // Corrupt the stored path to point outside (e.g. a tampered database).
    cortex.db.run('UPDATE documents SET path = ? WHERE id = ?', ['/etc/passwd', id]);
    await expect(cortex.docs.get(id)).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ROOT' });
    expect(() => cortex.docs.safePathFor(id)).toThrow(expect.objectContaining({ code: 'PATH_OUTSIDE_ROOT' }) as Error);
    expect(cortex.docs.findByPath(path.join(root.path, '..', 'x.md'))).toBeNull();
    await cortex.close();
  });

  it('resolves wikilink targets by file name and alias', async () => {
    const vault = tempDir('vault-');
    writeFiles(vault, { 'Deep Work.md': '---\naliases: [Focus]\n---\n# DW', 'code.ts': 'x' });
    const cortex = await openCortex();
    await cortex.roots.add(vault);
    await drain(cortex);
    expect(cortex.docs.resolveLink('deep work')?.title).toBe('Deep Work');
    expect(cortex.docs.resolveLink('Focus')?.title).toBe('Deep Work');
    expect(cortex.docs.resolveLink('code.ts')?.title).toBe('code.ts');
    expect(cortex.docs.resolveLink('code')).toBeNull();
    await cortex.close();
  });

  it('clips a web page into the Inbox and indexes it', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<html><head><title>Clip</title></head><body><article><h1>Clipped Article</h1>${'<p>The clipped article talks about local-first software and CRDT synchronization in depth.</p>'.repeat(6)}</article></body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const cortex = await openCortex({
      fetchOptions: {
        resolver: (h) => (h === 'blog.test' ? Promise.resolve([{ address: '127.0.0.1', family: 4 }]) : Promise.reject(new Error('nx'))),
        isAllowedIp: (ip) => (ip === '127.0.0.1' ? { allowed: true, reason: 'test' } : defaultIpPolicy(ip)),
      },
    });
    const doc = await cortex.docs.clip(`http://blog.test:${port}/post`);
    expect(doc.title).toBe('Clip');
    expect(doc.tags).toEqual(['clipping']);
    const text = readFileSync(doc.path, 'utf8');
    expect(text).toContain(`source: http://blog.test:${port}/post`);
    expect((await cortex.search.search({ query: 'CRDT synchronization', mode: 'lexical', filters: {}, limit: 3 })).results[0]?.docId).toBe(doc.id);
    await expect(cortex.docs.clip('http://169.254.169.254/latest')).rejects.toMatchObject({ code: 'URL_BLOCKED' });
    await cortex.close();
    server.close();
    writeFileSync(path.join(tempDir(), 'noop'), '');
  });
});
