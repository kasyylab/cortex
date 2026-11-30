-- SQLite FTS5 full-text index with BM25 ranking and diacritic folding.
CREATE VIRTUAL TABLE notes_fts USING fts5(
  title,
  body,
  tokenize = 'unicode61 remove_diacritics 2'
);

INSERT INTO notes_fts (title, body) VALUES
  ('Călătorie în Transilvania', 'Brașov, Sighișoara și Castelul Bran'),
  ('Spaced Repetition', 'Review at increasing intervals to beat the forgetting curve');

-- Lower bm25() is better; weight the title column 8x more than the body.
SELECT title, bm25(notes_fts, 8.0, 1.0) AS score,
       snippet(notes_fts, 1, '[', ']', '…', 12) AS snippet
FROM notes_fts
WHERE notes_fts MATCH '"brasov" OR "forgetting"'
ORDER BY score
LIMIT 10;
