import { protocol } from 'electron';
import type { Cortex } from '../application/cortex';
import { ASSET_SCHEME } from '../shared/assetUrl';
import { serveAsset } from './assetResponse';

/** Must run before `app.whenReady()`: a standard, secure scheme the CSP can allow for images. */
export function registerAssetScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: ASSET_SCHEME, privileges: { standard: true, secure: true } }]);
}

/** Serves images referenced by notes; see serveAsset for the checks. */
export function handleAssetProtocol(getCortex: () => Cortex | null): void {
  protocol.handle(ASSET_SCHEME, async (request) => {
    const cortex = getCortex();
    if (!cortex) return new Response(null, { status: 503 });
    const res = await serveAsset(cortex.docs, request.url);
    return new Response(res.body ? Buffer.from(res.body) : null, { status: res.status, headers: res.headers });
  });
}
