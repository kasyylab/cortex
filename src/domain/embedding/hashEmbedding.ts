import { STOPWORDS, fnv1a32, foldDiacritics } from '../text';

export const HASH_EMBEDDING_DIMENSIONS = 256;

/**
 * Deterministic "semantic-ish" embedding used by the mock provider: signed feature hashing of
 * word unigrams (weight 1.0), light stems (weight 0.6) and character trigrams (weight 0.35),
 * followed by L2 normalization. Similar wording ⇒ similar vectors, fully offline.
 */
export function hashEmbed(text: string, dimensions = HASH_EMBEDDING_DIMENSIONS): Float32Array {
  const v = new Float32Array(dimensions);
  const folded = foldDiacritics(text).toLowerCase();
  const words = folded.match(/[\p{L}\p{N}]+/gu) ?? [];
  const add = (feature: string, weight: number): void => {
    const h = fnv1a32(feature);
    const idx = h % dimensions;
    const sign = (h >>> 31) === 1 ? -1 : 1;
    v[idx] = (v[idx] ?? 0) + sign * weight;
  };
  for (const w of words) {
    if (w.length < 2 || STOPWORDS.has(w)) continue;
    add(`w:${w}`, 1);
    if (w.length > 5) add(`s:${w.slice(0, 5)}`, 0.6);
    const padded = `^${w}$`;
    for (let i = 0; i + 3 <= padded.length; i++) add(`t:${padded.slice(i, i + 3)}`, 0.35);
  }
  let n = 0;
  for (let i = 0; i < dimensions; i++) n += (v[i] ?? 0) * (v[i] ?? 0);
  n = Math.sqrt(n);
  if (n > 0) for (let i = 0; i < dimensions; i++) v[i] = (v[i] ?? 0) / n;
  return v;
}
