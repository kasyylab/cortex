import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChokidarWatcher } from '../../src/adapters/watcher/chokidarWatcher';
import { silentLogger } from '../../src/application/logger';
import { canonicalize } from '../../src/application/security/pathGuard';
import { cleanupTemps, drain, openCortex, tempDir, waitFor, writeFiles } from '../helpers/env';

afterEach(cleanupTemps);

describe('folder watcher (chokidar)', () => {
  it('indexes additions, edits, renames, and deletions in real time', async () => {
    const vault = canonicalize(tempDir('watch-'));
    writeFiles(vault, { 'start.md': '# Start\ninitial' });
    const cortex = await openCortex({
      watcherFactory: (onEvent, supports) => new ChokidarWatcher(onEvent, supports, silentLogger, 50),
    });
    await cortex.roots.add(vault);
    await drain(cortex);
    const titles = (): string[] => cortex.store.listDocs({ limit: 100 }).map((d) => d.title).sort();
    expect(titles()).toEqual(['start']);

    writeFileSync(path.join(vault, 'new.md'), '# New\nfresh note about watchers');
    mkdirSync(path.join(vault, 'sub'));
    writeFileSync(path.join(vault, 'sub', 'deep.md'), '# Deep');
    writeFileSync(path.join(vault, 'ignored.bin'), 'binary');
    writeFileSync(path.join(vault, '.hidden.md'), '# hidden');
    await waitFor(() => titles().length === 3);
    expect(titles()).toEqual(['deep', 'new', 'start']);

    writeFileSync(path.join(vault, 'new.md'), '# New\nedited content mentions zeppelins');
    await waitFor(() => cortex.store.lexicalSearch('"zeppelins"', {}, 5).length === 1);

    renameSync(path.join(vault, 'new.md'), path.join(vault, 'renamed.md'));
    await waitFor(() => titles().includes('renamed') && !titles().includes('new'));

    rmSync(path.join(vault, 'sub'), { recursive: true });
    await waitFor(() => !titles().includes('deep'));
    rmSync(path.join(vault, 'start.md'));
    await waitFor(() => titles().length === 1);
    expect(titles()).toEqual(['renamed']);
    await cortex.close();
  });
});
