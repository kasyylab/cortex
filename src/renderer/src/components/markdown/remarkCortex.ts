import type { Image, Link, PhrasingContent, Root, Text } from 'mdast';
import { visit, SKIP } from 'unist-util-visit';
import { parseWikilinkInner } from '../../../../domain/markdown/links';

export const WIKILINK_PREFIX = '#cortex-link:';
export const CITATION_PREFIX = '#cortex-cite:';

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;

const PATTERN = /!?\[\[([^[\]\n]+?)\]\]|\[(\d{1,3})\]/g;

/**
 * remark plugin: turns `[[Target#Heading|Alias]]` into internal links and (optionally) `[n]` into
 * citation links. Links are encoded as hash URLs so react-markdown's URL sanitizer keeps them.
 */
export function remarkCortex(options: { citations?: boolean } = {}) {
  return (tree: Root): void => {
    visit(tree, 'text', (node: Text, index, parent) => {
      if (!parent || index === undefined || parent.type === 'link' || parent.type === 'linkReference') return;
      const value = node.value;
      const parts: PhrasingContent[] = [];
      let last = 0;
      for (const m of value.matchAll(PATTERN)) {
        const isCitation = m[2] !== undefined;
        if (isCitation && !options.citations) continue;
        if (m.index > last) parts.push({ type: 'text', value: value.slice(last, m.index) });
        if (isCitation) {
          const link: Link = { type: 'link', url: `${CITATION_PREFIX}${m[2]}`, children: [{ type: 'text', value: m[2] ?? '' }] };
          parts.push(link);
        } else if (m[0].startsWith('!') && IMAGE_EXT.test(parseWikilinkInner(m[1] ?? '').target)) {
          // ![[diagram.png]] / ![[diagram.png|Caption]] embeds render as images.
          const parsed = parseWikilinkInner(m[1] ?? '');
          const image: Image = { type: 'image', url: parsed.target, alt: parsed.alias ?? parsed.target };
          parts.push(image);
        } else {
          const parsed = parseWikilinkInner(m[1] ?? '');
          const label = parsed.alias ?? (parsed.heading && parsed.target ? `${parsed.target} › ${parsed.heading}` : parsed.target || parsed.heading || '');
          const url = `${WIKILINK_PREFIX}${encodeURIComponent(parsed.target)}${parsed.heading ? `#${encodeURIComponent(parsed.heading)}` : ''}`;
          parts.push({ type: 'link', url, children: [{ type: 'text', value: label }] });
        }
        last = m.index + m[0].length;
      }
      if (parts.length === 0) return;
      if (last < value.length) parts.push({ type: 'text', value: value.slice(last) });
      parent.children.splice(index, 1, ...parts);
      return [SKIP, index + parts.length];
    });
  };
}

export function decodeWikilink(href: string): { target: string; heading: string | null } {
  const rest = href.slice(WIKILINK_PREFIX.length);
  const [t = '', h] = rest.split('#', 2);
  return { target: decodeURIComponent(t), heading: h ? decodeURIComponent(h) : null };
}
