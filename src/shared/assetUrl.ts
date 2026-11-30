/**
 * `cortex-asset://` URLs let the sandboxed renderer show local images referenced by a note
 * (`![alt](./img.png)`). The URL carries the note id and the reference exactly as written; the main
 * process resolves it relative to the note and checks it against the approved folders.
 */

export const ASSET_SCHEME = 'cortex-asset';

export const IMAGE_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

/** True for references that point at a local file (no URL scheme, not protocol-relative). */
export function isLocalImageRef(src: string): boolean {
  const s = src.trim();
  if (s === '' || s.startsWith('//') || s.startsWith('#')) return false;
  if (/^[a-zA-Z]:[\\/]/.test(s)) return true; // Windows drive path
  return !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);
}

/**
 * The reference is base64url-encoded (UTF-8): unlike percent-encoding it can never be read as a
 * "." / ".." path segment by the URL parser, and it survives any characters a file name may contain.
 */
function toBase64Url(value: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(value)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const bin = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

export function buildAssetUrl(docId: string, src: string): string {
  return `${ASSET_SCHEME}://doc/${encodeURIComponent(docId)}/${toBase64Url(src)}`;
}

export function parseAssetUrl(url: string): { docId: string; src: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${ASSET_SCHEME}:` || u.hostname !== 'doc') return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  let docId: string;
  try {
    docId = decodeURIComponent(parts[0] as string);
  } catch {
    return null;
  }
  const src = fromBase64Url(parts[1] as string);
  if (!docId || !src || src.includes('\u0000')) return null;
  return { docId, src };
}
