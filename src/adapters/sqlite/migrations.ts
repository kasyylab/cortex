export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
CREATE TABLE roots (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user','inbox','sample')),
  added_at INTEGER NOT NULL
);
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  root_id TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
  path TEXT NOT NULL UNIQUE,
  rel_path TEXT NOT NULL,
  title TEXT NOT NULL,
  link_key TEXT NOT NULL,
  file_type TEXT NOT NULL,
  ext TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  frontmatter_json TEXT NOT NULL DEFAULT '{}',
  page_count INTEGER,
  word_count INTEGER NOT NULL DEFAULT 0,
  embedding BLOB,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  indexed_at INTEGER NOT NULL
);
CREATE INDEX idx_documents_link_key ON documents(link_key);
CREATE INDEX idx_documents_root ON documents(root_id);
CREATE TABLE doc_aliases (
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  alias_key TEXT NOT NULL,
  alias TEXT NOT NULL,
  PRIMARY KEY (doc_id, alias_key)
);
CREATE INDEX idx_doc_aliases_key ON doc_aliases(alias_key);
CREATE TABLE doc_tags (
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (doc_id, tag)
);
CREATE INDEX idx_doc_tags_tag ON doc_tags(tag);
CREATE TABLE links (
  id INTEGER PRIMARY KEY,
  source_doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  target_key TEXT NOT NULL,
  target_raw TEXT NOT NULL,
  heading TEXT,
  alias TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('wikilink','markdown')),
  position INTEGER NOT NULL
);
CREATE INDEX idx_links_target ON links(target_key);
CREATE INDEX idx_links_source ON links(source_doc_id);
CREATE TABLE chunks (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  text TEXT NOT NULL,
  heading_path TEXT NOT NULL DEFAULT '',
  char_start INTEGER NOT NULL,
  char_end INTEGER NOT NULL,
  page_start INTEGER,
  page_end INTEGER,
  line_start INTEGER,
  line_end INTEGER,
  embedding BLOB
);
CREATE INDEX idx_chunks_doc ON chunks(doc_id);
CREATE VIRTUAL TABLE chunks_fts USING fts5(title, heading, body, tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('index','remove')),
  path TEXT NOT NULL,
  root_id TEXT NOT NULL,
  force INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending','running','completed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  next_run_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_jobs_pending_path ON jobs(path) WHERE status = 'pending';
CREATE INDEX idx_jobs_status ON jobs(status, next_run_at);
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('complete','streaming','stopped','error')),
  citations_json TEXT NOT NULL DEFAULT '[]',
  trace_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_messages_conv ON messages(conversation_id, created_at);
`,
  },
  {
    version: 2,
    // Extracted text for formats whose source is not plain text (PDF pages, DOCX → Markdown), so the
    // Source Inspector can show exactly the text chunk offsets refer to.
    sql: `
ALTER TABLE documents ADD COLUMN extracted_text TEXT;
ALTER TABLE documents ADD COLUMN pages_json TEXT;
`,
  },
];
