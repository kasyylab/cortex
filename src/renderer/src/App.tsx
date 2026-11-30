import { useCallback, useEffect, useState } from 'react';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary, Spinner, Toasts } from './components/common';
import { Sidebar } from './components/Sidebar';
import { errorText, invoke, useEvent } from './lib/api';
import { navigate, routes, useRoute } from './lib/router';
import { useAppStore } from './lib/store';
import { ChatView } from './views/ChatView';
import { EvalView } from './views/EvalView';
import { GraphView } from './views/GraphView';
import { HealthView } from './views/HealthView';
import { NotesView } from './views/NotesView';
import { OnboardingView } from './views/OnboardingView';
import { SearchView } from './views/SearchView';
import { SettingsView } from './views/SettingsView';
import { SpotlightView } from './views/SpotlightView';

/**
 * Applies the theme: an explicit light/dark setting wins; "system" follows prefers-color-scheme
 * (which Electron's nativeTheme keeps in sync with the OS).
 */
function useTheme(): void {
  const source = useAppStore((s) => s.settings?.theme ?? 'system');
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = (): void => {
      document.documentElement.classList.toggle('dark', source === 'dark' || (source === 'system' && mq.matches));
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [source]);
}

export function App() {
  useTheme();
  const route = useRoute();
  const setSettings = useAppStore((s) => s.setSettings);
  useEvent('settings.changed', setSettings);
  useEffect(() => {
    // The spotlight window has no MainApp, so settings (theme) are loaded here for every window.
    invoke('settings.get')
      .then(setSettings)
      .catch(() => undefined);
  }, [setSettings]);
  if (route.path === '/spotlight') return <SpotlightView />;
  return <MainApp />;
}

function MainApp() {
  const route = useRoute();
  const { info, setInfo, setSettings, setProgress, paletteOpen, setPaletteOpen, toast, bumpDocs } = useAppStore();
  const [onboarding, setOnboarding] = useState<boolean | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    Promise.all([invoke('app.getInfo'), invoke('settings.get'), invoke('index.status')])
      .then(([i, s, st]) => {
        setInfo(i);
        setSettings(s);
        setProgress({ counts: st.counts, paused: st.paused, lastEvent: null });
        setOnboarding(i.firstRun);
      })
      .catch((e: unknown) => toast('error', `Could not reach the Cortex engine: ${errorText(e)}`));
  }, [setInfo, setSettings, setProgress, toast]);

  useEvent('index.progress', setProgress);
  useEvent('docs.changed', bumpDocs);
  useEvent('nav.navigate', (e) => navigate(e.route));

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(!useAppStore.getState().paletteOpen);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPaletteOpen]);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const paths = Array.from(e.dataTransfer.files)
        .map((f) => window.cortexApi.getPathForFile(f))
        .filter((p) => p.length > 0);
      if (paths.length === 0) return;
      invoke('docs.importPaths', { paths })
        .then((r) => {
          if (r.imported.length) toast('success', `Imported ${r.imported.length} file(s) into your Inbox`);
          for (const rej of r.rejected) toast('error', `${rej.path}: ${rej.reason}`);
          const first = r.imported[0] ?? r.opened[0];
          if (first) navigate(routes.note(first.id));
        })
        .catch((err: unknown) => toast('error', errorText(err)));
    },
    [toast],
  );

  if (onboarding === null) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner label="Starting Cortex…" />
      </div>
    );
  }
  if (onboarding) {
    return (
      <>
        <OnboardingView
          onDone={() => {
            setOnboarding(false);
            if (info) setInfo({ ...info, firstRun: false });
            // Paths such as the sample dataset change once the sample vault is loaded.
            invoke('app.getInfo')
              .then(setInfo)
              .catch(() => undefined);
          }}
        />
        <Toasts />
      </>
    );
  }

  const view = route.segments[0] ?? 'search';
  return (
    <div
      className="flex h-full"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <Sidebar route={route} />
      <main className="relative min-w-0 flex-1">
        <ErrorBoundary key={view}>
          {view === 'search' && <SearchView route={route} />}
          {view === 'notes' && <NotesView route={route} />}
          {view === 'chat' && <ChatView route={route} />}
          {view === 'graph' && <GraphView />}
          {view === 'health' && <HealthView />}
          {view === 'eval' && <EvalView />}
          {view === 'settings' && <SettingsView />}
        </ErrorBoundary>
        {dragging && (
          <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-brand-500 bg-brand-50/80 text-lg font-semibold text-brand-700 dark:bg-brand-500/10 dark:text-brand-100">
            Drop files to open or import them into your Inbox
          </div>
        )}
      </main>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <Toasts />
    </div>
  );
}
