import { Plus, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { fieldsToYaml, joinFrontmatter, parseFields, splitFrontmatter, type FieldKind, type FrontmatterField } from './frontmatter';

export interface FrontmatterEditorProps {
  content: string;
  onChange: (content: string) => void;
  readOnly?: boolean;
}

/** Structured YAML frontmatter editor (text / list / boolean / number fields) bound to the document text. */
export function FrontmatterEditor({ content, onChange, readOnly = false }: FrontmatterEditorProps) {
  const split = useMemo(() => splitFrontmatter(content), [content]);
  const parsed = useMemo((): { fields: FrontmatterField[]; error: string | null } => {
    try {
      return { fields: parseFields(split.yaml), error: null };
    } catch (err) {
      return { fields: [], error: err instanceof Error ? err.message.split('\n')[0] ?? 'Invalid YAML' : 'Invalid YAML' };
    }
  }, [split.yaml]);

  const commit = (fields: FrontmatterField[]): void => onChange(joinFrontmatter(fieldsToYaml(fields), split.body));
  const update = (i: number, patch: Partial<FrontmatterField>): void => commit(parsed.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  if (parsed.error) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200" role="alert">
        Frontmatter YAML is invalid ({parsed.error}). Fix it in the editor; the note body is still indexed.
      </div>
    );
  }
  return (
    <div className="space-y-1.5" data-testid="frontmatter-editor">
      {parsed.fields.length === 0 && <p className="text-xs text-slate-400">No properties.</p>}
      {parsed.fields.map((f, i) => (
        <div key={`${i}-${f.key}`} className="flex items-center gap-1">
          <input className="input w-24 shrink-0 px-1.5 py-1 text-xs font-medium" aria-label="Property name" defaultValue={f.key} readOnly={readOnly} onBlur={(e) => e.target.value !== f.key && update(i, { key: e.target.value })} />
          <select className="input w-16 shrink-0 px-1 py-1 text-xs" aria-label="Property type" value={f.kind} disabled={readOnly} onChange={(e) => update(i, { kind: e.target.value as FieldKind })}>
            <option value="text">text</option>
            <option value="list">list</option>
            <option value="number">num</option>
            <option value="boolean">bool</option>
          </select>
          {f.kind === 'boolean' ? (
            <input type="checkbox" aria-label={`${f.key} value`} checked={f.value === 'true'} disabled={readOnly} onChange={(e) => update(i, { value: String(e.target.checked) })} />
          ) : (
            <input className="input min-w-0 flex-1 px-1.5 py-1 text-xs" aria-label={`${f.key} value`} defaultValue={f.value} readOnly={readOnly} placeholder={f.kind === 'list' ? 'a, b, c' : ''} onBlur={(e) => e.target.value !== f.value && update(i, { value: e.target.value })} />
          )}
          {!readOnly && (
            <button type="button" className="btn btn-ghost p-1" aria-label={`Remove ${f.key}`} onClick={() => commit(parsed.fields.filter((_, j) => j !== i))}>
              <Trash2 size={13} />
            </button>
          )}
        </div>
      ))}
      {!readOnly && (
        <button
          type="button"
          className="btn btn-ghost px-1.5 py-1 text-xs"
          onClick={() => {
            const taken = new Set(parsed.fields.map((f) => f.key));
            let key = 'property';
            for (let n = 2; taken.has(key); n++) key = `property${n}`;
            commit([...parsed.fields, { key, kind: 'text', value: '' }]);
          }}
        >
          <Plus size={13} /> Add property
        </button>
      )}
    </div>
  );
}
