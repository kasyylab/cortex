import { STOPWORDS, fnv1a32, foldDiacritics } from '../text';

export const HASH_EMBEDDING_DIMENSIONS = 512;

/**
 * Deterministic "semantic-ish" embedding used by the mock provider: signed feature hashing of
 * binary features — words (1.0), 5-letter stems (0.6), and character trigrams (0.15) — followed by
 * L2 normalization. Binary (set) features keep long chunks from dominating; stems and trigrams give
 * some robustness to inflection ("reviews" ≈ "reviewing"). Fully offline and reproducible.
 */
export function hashEmbed(text: string, dimensions = HASH_EMBEDDING_DIMENSIONS): Float32Array {
  const features = new Map<string, number>();
  const add = (feature: string, weight: number): void => {
    if ((features.get(feature) ?? 0) < weight) features.set(feature, weight);
  };
  const words = foldDiacritics(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const w of words) {
    if (w.length < 2 || STOPWORDS.has(w)) continue;
    add(`w:${w}`, 1);
    if (w.length > 5) add(`s:${w.slice(0, 5)}`, 0.6);
    const padded = `^${w}$`;
    for (let i = 0; i + 3 <= padded.length; i++) add(`t:${padded.slice(i, i + 3)}`, 0.15);
  }
  const v = new Float32Array(dimensions);
  for (const [feature, weight] of features) {
    const h = fnv1a32(feature);
    const idx = h % dimensions;
    const sign = (fnv1a32(feature, 0x2c1b3c6d) & 1) === 1 ? -1 : 1;
    v[idx] = (v[idx] ?? 0) + sign * weight;
  }
  let n = 0;
  for (let i = 0; i < dimensions; i++) n += (v[i] ?? 0) * (v[i] ?? 0);
  n = Math.sqrt(n);
  if (n > 0) for (let i = 0; i < dimensions; i++) v[i] = (v[i] ?? 0) / n;
  return v;
}
