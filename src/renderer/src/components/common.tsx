import { AlertTriangle, Loader2, X } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import type { SnippetPart } from '../../../shared/schemas';
import { useAppStore } from '../lib/store';

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-slate-500" role="status">
      <Loader2 size={16} className="animate-spin" />
      {label}
    </span>
  );
}

export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-slate-500">
      {icon}
      <p className="font-medium text-slate-700 dark:text-slate-300">{title}</p>
      {children && <div className="max-w-md text-sm">{children}</div>}
    </div>
  );
}

export function ErrorNote({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300" role="alert">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      <span className="selectable">{message}</span>
    </div>
  );
}

export function Snippet({ parts, className }: { parts: readonly SnippetPart[]; className?: string }) {
  return (
    <p className={`selectable text-sm leading-6 text-slate-600 dark:text-slate-400 ${className ?? ''}`}>
      {parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </p>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">{children}</kbd>;
}

export function Toasts() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismiss);
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-96 flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' ? 'alert' : 'status'}
          className={`pointer-events-auto flex items-start gap-2 rounded-lg border p-3 text-sm shadow-lg ${
            t.kind === 'error'
              ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200'
              : t.kind === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
                : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
          }`}
        >
          <span className="selectable flex-1">{t.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)} className="opacity-60 hover:opacity-100">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('UI error', error, info.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="p-8">
          <ErrorNote message={`Something went wrong in this view: ${this.state.error.message}`} />
          <button type="button" className="btn mt-4" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function FileTypeBadge({ type }: { type: string }) {
  const colors: Record<string, string> = {
    markdown: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
    pdf: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
    docx: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300',
    code: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
    text: 'bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300',
  };
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase ${colors[type] ?? colors['text']}`}>{type === 'markdown' ? 'md' : type}</span>;
}
