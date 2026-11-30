import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
/** Extra Chromium flags, e.g. CORTEX_E2E_ARGS="--no-sandbox" in containers without a setuid sandbox. */
const EXTRA_ARGS = (process.env['CORTEX_E2E_ARGS'] ?? '').split(' ').filter(Boolean);
/** Optional path to a packaged executable (e.g. dist/linux-unpacked/cortex) instead of out/main. */
const EXECUTABLE = process.env['CORTEX_E2E_EXECUTABLE'];

let app: ElectronApplication;
let page: Page;
let userData: string;

async function mainWindow(electronApp: ElectronApplication): Promise<Page> {
  for (let i = 0; i < 100; i++) {
    const win = electronApp.windows().find((w) => !w.url().includes('#/spotlight') && w.url() !== 'about:blank');
    if (win) return win;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Main window did not open');
}

test.beforeAll(async () => {
  userData = mkdtempSync(path.join(tmpdir(), 'cortex-e2e-'));
  app = await electron.launch({
    ...(EXECUTABLE ? { executablePath: EXECUTABLE, args: EXTRA_ARGS } : { args: [path.join(ROOT, 'out/main/index.js'), ...EXTRA_ARGS] }),
    cwd: ROOT,
    env: { ...process.env, CORTEX_USER_DATA: userData, NODE_ENV: 'production' },
  });
  page = await mainWindow(app);
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close();
  rmSync(userData, { recursive: true, force: true });
});

test('sample vault → hybrid search → note → grounded chat → citation → knowledge graph', async () => {
  // Security posture of the renderer.
  const exposed = await page.evaluate(() => ({ api: typeof window.cortexApi, require: typeof (window as unknown as { require?: unknown }).require, process: typeof (window as unknown as { process?: unknown }).process }));
  expect(exposed).toEqual({ api: 'object', require: 'undefined', process: 'undefined' });
  const webPrefs = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => {
    // Not in Electron's .d.ts, but available at runtime: the effective preferences of the page.
    const p = (w.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences | null }).getLastWebPreferences();
    return { contextIsolation: p?.contextIsolation, nodeIntegration: p?.nodeIntegration, sandbox: p?.sandbox };
  }));
  for (const p of webPrefs) expect(p).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true });

  // 1. First-run onboarding: load the bundled sample vault.
  await expect(page.getByTestId('onboarding')).toBeVisible();
  await page.getByTestId('load-sample').click();
  await expect(page.getByTestId('index-status')).toContainText('Index up to date', { timeout: 90_000 });

  // 2. Hybrid search with score breakdown.
  const search = page.getByTestId('search-input');
  await expect(search).toHaveValue('forgetting curve');
  const first = page.getByTestId('search-result').first();
  await expect(first).toContainText('Forgetting Curve');
  await expect(first.getByTestId('score-breakdown')).toContainText('RRF');
  await search.fill('Brasov Sighisoara');
  await expect(page.getByTestId('search-result').first()).toContainText('Călătorie în Transilvania');
  await search.fill('forgetting curve');
  await expect(page.getByTestId('search-result').first()).toContainText('Forgetting Curve');

  // 3. Open the note: editor + live preview (KaTeX) + backlinks.
  await page.getByTestId('search-result').first().click();
  await expect(page.getByTestId('note-title')).toContainText('Forgetting Curve');
  await expect(page.getByTestId('markdown-editor')).toBeVisible();
  await expect(page.getByTestId('note-preview').locator('.katex').first()).toBeVisible();
  await expect(page.getByTestId('backlinks')).toContainText('Spaced Repetition');

  // 3b. A frontmatter-only tag chip opens Search with the tag filter (inline search would miss it).
  await page.getByTestId('tag-chip').filter({ hasText: '#psychology' }).click();
  await expect(page.getByLabel('Tag filter')).toHaveValue('psychology');
  await expect(page.getByTestId('tagged-notes')).toContainText('Forgetting Curve');

  // 4. Grounded RAG chat with streaming and citations.
  await page.getByTestId('nav-chat').click();
  await page.getByTestId('new-chat').click();
  await page.getByTestId('chat-input').fill('How does reciprocal rank fusion combine rankings?');
  await page.getByTestId('chat-send').click();
  const answer = page.getByTestId('message-assistant').last();
  await expect(answer.getByTestId('citation-list')).toBeVisible({ timeout: 60_000 });
  await expect(answer.getByTestId('retrieval-trace')).toBeVisible();

  // 5. Click an inline citation → Source Inspector highlights the exact passage.
  await answer.locator('button[data-testid^="citation-"]').first().click();
  const inspector = page.getByTestId('source-inspector');
  await expect(inspector).toBeVisible();
  await expect(inspector.getByTestId('inspector-passage')).not.toBeEmpty();
  const passage = (await inspector.getByTestId('inspector-passage').textContent()) ?? '';
  expect(passage.length).toBeGreaterThan(20);

  // 6. Knowledge graph.
  await page.getByTestId('nav-graph').click();
  await expect(page.getByTestId('graph-canvas')).toBeVisible();
  await expect(page.getByTestId('graph-counts')).toContainText('22 notes');

  // 7. Local images render through the PathGuard-checked cortex-asset:// protocol.
  await page.getByTestId('nav-notes').click();
  await page.getByTestId('notes-list').getByText('Welcome to the Cortex Sample Vault').click();
  const logo = page.getByTestId('note-preview').getByTestId('local-image');
  await expect(logo).toHaveAttribute('src', /^cortex-asset:\/\/doc\//);
  await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);

  // 8. Command palette jumps to a note.
  await page.keyboard.press('Control+K');
  await page.getByLabel('Command palette input').fill('pomodoro');
  await expect(page.getByRole('option', { name: /Pomodoro Technique/ }).first()).toBeVisible();
  await page.keyboard.press('Escape');
});

test.describe('closing the main window with close-to-tray off', () => {
  test('quits the app even though the hidden spotlight window exists (bug 1)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cortex-e2e-quit-'));
    const quitApp = await electron.launch({
      ...(EXECUTABLE ? { executablePath: EXECUTABLE, args: EXTRA_ARGS } : { args: [path.join(ROOT, 'out/main/index.js'), ...EXTRA_ARGS] }),
      cwd: ROOT,
      env: { ...process.env, CORTEX_USER_DATA: dir, NODE_ENV: 'production' },
    });
    try {
      const win = await mainWindow(quitApp);
      await win.waitForLoadState('domcontentloaded');
      await win.evaluate(() => window.cortexApi.invoke('settings.update', { closeToTray: false }));
      expect(await quitApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2);
      const exited = new Promise<number | null>((resolve) => quitApp.process().once('exit', (code) => resolve(code)));
      await quitApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()
          .find((w) => !w.webContents.getURL().includes('spotlight'))
          ?.close();
      });
      const code = await Promise.race([exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000))]);
      expect(code).not.toBe('timeout');
    } finally {
      if (quitApp.process().exitCode === null) await quitApp.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
