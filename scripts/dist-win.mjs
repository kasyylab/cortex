// Builds the Windows NSIS installer and portable .exe. On Linux/macOS the NSIS uninstaller is
// extracted with electron-builder's pure-JS reader (scripts/nsis-wine-shim) instead of Wine.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const env = { ...process.env };
if (process.platform !== 'win32' && !env.ELECTRON_BUILDER_WINE_TOOLSET_DIR && env.USE_SYSTEM_WINE !== 'true') {
  env.ELECTRON_BUILDER_WINE_TOOLSET_DIR = path.join(import.meta.dirname, 'nsis-wine-shim');
}
const bin = process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder';
const res = spawnSync(path.join(import.meta.dirname, '..', 'node_modules', '.bin', bin), ['--win', 'nsis', 'portable', '--x64', ...process.argv.slice(2)], { stdio: 'inherit', env, shell: process.platform === 'win32' });
process.exit(res.status ?? 1);
