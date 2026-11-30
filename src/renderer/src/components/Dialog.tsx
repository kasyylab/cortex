import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

export interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  actions: ReactNode;
  testId?: string;
}

/** Small modal dialog: Escape or the backdrop closes it; focus moves to the first field or button. */
export function Dialog({ title, onClose, children, actions, testId }: DialogProps) {
  const panel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const first = panel.current?.querySelector<HTMLElement>('input, textarea, select, button[data-autofocus]');
    first?.focus();
    if (first instanceof HTMLInputElement) first.select();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 pt-[18vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} data-testid={testId} className="w-[460px] max-w-[92vw] rounded-xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900" onMouseDown={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center">
          <h2 className="flex-1 font-semibold">{title}</h2>
          <button type="button" className="btn btn-ghost p-1" aria-label="Close dialog" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="space-y-3 text-sm">{children}</div>
        <div className="mt-5 flex justify-end gap-2">{actions}</div>
      </div>
    </div>
  );
}
