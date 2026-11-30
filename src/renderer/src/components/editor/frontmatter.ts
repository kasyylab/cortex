import { parse, stringify } from 'yaml';
import { frontmatterEnd } from '../../../../domain/markdown/structure';

export type FieldKind = 'text' | 'list' | 'boolean' | 'number';

export interface FrontmatterField {
  key: string;
  kind: FieldKind;
  value: string;
}

export interface SplitDocument {
  hasFrontmatter: boolean;
  yaml: string;
  body: string;
}

export function splitFrontmatter(content: string): SplitDocument {
  const end = frontmatterEnd(content);
  if (end === 0) return { hasFrontmatter: false, yaml: '', body: content };
  const block = content.slice(0, end);
  const yaml = block.replace(/^\uFEFF?---[ \t]*\r?\n/, '').replace(/\r?\n?(?:---|\.\.\.)[ \t]*(?:\r?\n)?$/, '');
  return { hasFrontmatter: true, yaml, body: content.slice(end) };
}

/** Parses YAML frontmatter into editable fields; throws with the YAML error on invalid input. */
export function parseFields(yaml: string): FrontmatterField[] {
  if (yaml.trim() === '') return [];
  const data: unknown = parse(yaml);
  if (data === null || data === undefined) return [];
  if (typeof data !== 'object' || Array.isArray(data)) throw new Error('Frontmatter must be a key: value mapping');
  return Object.entries(data as Record<string, unknown>).map(([key, value]): FrontmatterField => {
    if (Array.isArray(value)) return { key, kind: 'list', value: value.map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(', ') };
    if (typeof value === 'boolean') return { key, kind: 'boolean', value: String(value) };
    if (typeof value === 'number') return { key, kind: 'number', value: String(value) };
    if (value instanceof Date) return { key, kind: 'text', value: value.toISOString().slice(0, 10) };
    if (value !== null && typeof value === 'object') return { key, kind: 'text', value: JSON.stringify(value) };
    return { key, kind: 'text', value: typeof value === 'string' ? value : value === null || value === undefined ? '' : JSON.stringify(value) };
  });
}

export function fieldsToYaml(fields: readonly FrontmatterField[]): string {
  const obj: Record<string, unknown> = {};
  for (const f of fields) {
    const key = f.key.trim();
    if (!key) continue;
    if (f.kind === 'list') obj[key] = f.value.split(',').map((s) => s.trim()).filter(Boolean);
    else if (f.kind === 'boolean') obj[key] = f.value === 'true';
    else if (f.kind === 'number') obj[key] = Number.isFinite(Number(f.value)) ? Number(f.value) : f.value;
    else obj[key] = f.value;
  }
  return Object.keys(obj).length ? stringify(obj).trimEnd() : '';
}

/** Rebuilds the document with new frontmatter (or none when empty). */
export function joinFrontmatter(yaml: string, body: string): string {
  if (yaml.trim() === '') return body.replace(/^\r?\n/, '');
  return `---\n${yaml}\n---\n${body}`;
}
