import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../src/adapters/sqlite/database';
import { MIGRATIONS } from '../../src/adapters/sqlite/migrations';

const dirs: string[] = [];
function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-db-'));
  dirs.push(dir);
  return join(dir, 'cortex.db');
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('Database (node:sqlite)', () => {
  it('applies migrations once and records the schema version', () => {
    const path = tempDb();
    const db = Database.open(path);
    expect(db.schemaVersion()).toBe(MIGRATIONS.length);
    db.close();
    const again = Database.open(path);
    expect(again.schemaVersion()).toBe(MIGRATIONS.length);
    const tables = again.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type IN ('table') ORDER BY name").map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(['documents', 'chunks', 'chunks_fts', 'jobs', 'links', 'messages', 'roots']));
    again.close();
  });

  it('uses WAL journaling and enforces foreign keys', () => {
    const db = Database.open(tempDb());
    expect(db.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode).toBe('wal');
    expect(db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys).toBe(1);
    expect(() =>
      db.run("INSERT INTO documents (id, root_id, path, rel_path, title, link_key, file_type, ext, size, mtime_ms, content_hash, indexed_at) VALUES ('d','missing','/p','p','t','t','markdown','.md',0,0,'h',0)"),
    ).toThrow(/FOREIGN KEY/);
    db.close();
  });

  it('FTS5 matches Romanian text regardless of diacritics', () => {
    const db = Database.open(':memory:');
    db.run('INSERT INTO chunks_fts(rowid, title, heading, body) VALUES (1, ?, ?, ?)', ['Călătorie', 'Brașov', 'Știință și învățare în Țara Bârsei, lângă Râșnov.']);
    for (const q of ['stiinta', 'știință', 'invatare', 'tara', 'barsei', 'rasnov', 'brasov', 'calatorie']) {
      const rows = db.all('SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ?', [`"${q}"`]);
      expect(rows, q).toHaveLength(1);
    }
    db.close();
  });

  it('rolls back nested transactions on error', () => {
    const db = Database.open(':memory:');
    db.run("INSERT INTO settings(key, value_json) VALUES ('a', '1')");
    expect(() =>
      db.transaction(() => {
        db.run("UPDATE settings SET value_json = '2' WHERE key = 'a'");
        db.transaction(() => {
          db.run("INSERT INTO settings(key, value_json) VALUES ('b', '1')");
          throw new Error('boom');
        });
      }),
    ).toThrow('boom');
    expect(db.get<{ value_json: string }>("SELECT value_json FROM settings WHERE key = 'a'")?.value_json).toBe('1');
    expect(db.get("SELECT 1 FROM settings WHERE key = 'b'")).toBeUndefined();
    const kept = db.transaction(() => {
      db.run("INSERT INTO settings(key, value_json) VALUES ('c', '1')");
      try {
        db.transaction(() => {
          db.run("INSERT INTO settings(key, value_json) VALUES ('d', '1')");
          throw new Error('inner');
        });
      } catch {
        // inner savepoint rolled back, outer continues
      }
      return db.all('SELECT key FROM settings ORDER BY key').map((r) => r['key']);
    });
    expect(kept).toEqual(['a', 'c']);
    db.close();
  });

  it('round-trips Float32Array embeddings as BLOBs', () => {
    const db = Database.open(':memory:');
    db.run("INSERT INTO roots(id, path, label, kind, added_at) VALUES ('r', '/r', 'r', 'user', 0)");
    db.run("INSERT INTO documents (id, root_id, path, rel_path, title, link_key, file_type, ext, size, mtime_ms, content_hash, indexed_at, embedding) VALUES ('d','r','/p','p','t','t','markdown','.md',0,0,'h',0, ?)", [
      new Uint8Array(new Float32Array([0.5, -1.25, 3]).buffer),
    ]);
    const row = db.get<{ embedding: Uint8Array }>("SELECT embedding FROM documents WHERE id = 'd'");
    expect(row?.embedding).toBeInstanceOf(Uint8Array);
    const bytes = row?.embedding ?? new Uint8Array();
    expect(Array.from(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4))).toEqual([0.5, -1.25, 3]);
    db.close();
  });
});
