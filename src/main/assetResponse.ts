import { readFile } from 'node:fs/promises';
import type { DocumentsService } from '../application/documents/documentsService';
import { isCortexError } from '../domain/errors';
import { parseAssetUrl } from '../shared/assetUrl';

export interface AssetResponse {
  status: number;
  body: Uint8Array | null;
  headers: Record<string, string>;
}

function statusFor(err: unknown): number {
  if (!isCortexError(err)) return 500;
  if (err.code === 'NOT_FOUND') return 404;
  if (err.code === 'PATH_OUTSIDE_ROOT') return 403;
  return 400;
}

/**
 * Core of the cortex-asset:// handler (Electron-free for testing): parse the URL, resolve the image
 * through DocumentsService.resolveAsset (image types only, PathGuard-checked), and read it.
 */
export async function serveAsset(docs: DocumentsService, url: string): Promise<AssetResponse> {
  const parsed = parseAssetUrl(url);
  if (!parsed) return { status: 400, body: null, headers: {} };
  try {
    const { path, mime } = await docs.resolveAsset(parsed.docId, parsed.src);
    return {
      status: 200,
      body: await readFile(path),
      headers: { 'content-type': mime, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" },
    };
  } catch (err) {
    return { status: statusFor(err), body: null, headers: {} };
  }
}
