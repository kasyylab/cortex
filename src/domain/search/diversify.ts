/**
 * Picks up to `limit` items in rank order, allowing at most `maxPerDoc` per document so one long
 * document cannot crowd out the rest. If fewer than `limit` items pass the cap (for example a chat
 * scoped to one PDF), the remaining slots are filled with the skipped items, still in rank order.
 */
export function diversifyByDocument<T extends { docId: string }>(items: readonly T[], limit: number, maxPerDoc: number): T[] {
  const cap = Math.max(1, Math.floor(maxPerDoc));
  const perDoc = new Map<string, number>();
  const picked = new Set<number>();
  for (let i = 0; i < items.length && picked.size < limit; i++) {
    const docId = (items[i] as T).docId;
    const n = perDoc.get(docId) ?? 0;
    if (n >= cap) continue;
    perDoc.set(docId, n + 1);
    picked.add(i);
  }
  for (let i = 0; i < items.length && picked.size < limit; i++) picked.add(i);
  return [...picked].sort((a, b) => a - b).map((i) => items[i] as T);
}
