/// <reference lib="dom" />
// The clipper manipulates a linkedom DOM, so this module (only) needs DOM typings.
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { stringify } from 'yaml';
import { CortexError } from '../../domain/errors';
import { createTurndown } from '../parsers/docx';
import { safeFetch, type SafeFetchOptions } from './safeFetch';

export interface ClippedArticle {
  url: string;
  title: string;
  byline: string | null;
  siteName: string | null;
  excerpt: string | null;
  markdown: string;
}

function absolutize(doc: Document, baseUrl: string): void {
  const fix = (el: Element, attr: string): void => {
    const v = el.getAttribute(attr);
    if (!v) return;
    try {
      const abs = new URL(v, baseUrl);
      if (abs.protocol === 'javascript:' || abs.protocol === 'data:' || abs.protocol === 'vbscript:') el.removeAttribute(attr);
      else el.setAttribute(attr, abs.toString());
    } catch {
      el.removeAttribute(attr);
    }
  };
  doc.querySelectorAll('a[href]').forEach((el) => fix(el, 'href'));
  doc.querySelectorAll('img[src]').forEach((el) => fix(el, 'src'));
}

/** Extracts the readable article from HTML and converts it to Markdown. */
export function extractArticle(html: string, url: string): ClippedArticle {
  const { document } = parseHTML(html);
  const doc = document;
  absolutize(doc, url);
  const fallbackTitle = doc.querySelector('title')?.textContent?.trim() || new URL(url).hostname;
  const article = new Readability(doc, { charThreshold: 200 }).parse();
  const td = createTurndown();
  let body: string;
  if (article?.content) {
    body = td.turndown(article.content);
  } else {
    const main = doc.querySelector('main, article, body');
    body = main ? td.turndown(main.innerHTML) : '';
  }
  body = body.replace(/\n{3,}/g, '\n\n').trim();
  if (body === '') throw new CortexError('PARSE_FAILED', 'No readable content found on the page');
  return {
    url,
    title: (article?.title ?? '').trim() || fallbackTitle,
    byline: article?.byline?.trim() || null,
    siteName: article?.siteName?.trim() || null,
    excerpt: article?.excerpt?.trim() || null,
    markdown: body,
  };
}

/** Builds the note: YAML frontmatter (source, capture date) + title heading + article Markdown. */
export function clippingToMarkdown(a: ClippedArticle, capturedAt: Date): string {
  const fm: Record<string, unknown> = { title: a.title, source: a.url, captured: capturedAt.toISOString(), tags: ['clipping'] };
  if (a.byline) fm['author'] = a.byline;
  if (a.siteName) fm['site'] = a.siteName;
  return `---\n${stringify(fm).trim()}\n---\n\n# ${a.title}\n\n> Clipped from <${a.url}> on ${capturedAt.toISOString().slice(0, 10)}\n\n${a.markdown}\n`;
}

export async function clipUrl(url: string, opts: SafeFetchOptions = {}): Promise<ClippedArticle> {
  const res = await safeFetch(url, opts);
  if (res.contentType === 'text/plain') {
    return { url: res.url, title: new URL(res.url).pathname.split('/').pop() || new URL(res.url).hostname, byline: null, siteName: null, excerpt: null, markdown: res.body.trim() };
  }
  return extractArticle(res.body, res.url);
}
