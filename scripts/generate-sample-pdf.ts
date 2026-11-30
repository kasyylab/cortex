import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildPdf } from './lib/minimalPdf';

/** Generates sample_vault/papers/hybrid-retrieval-primer.pdf (a real, multi-page text PDF). */
const pages = [
  {
    paragraphs: [
      'A Practical Primer on Hybrid Retrieval',
      'Abstract. Retrieval systems for personal knowledge bases must find both exact matches, such as product codes and names, and passages that are related in meaning. This primer compares lexical retrieval with BM25, dense retrieval with vector embeddings, and rank fusion, and it explains how to evaluate them.',
      'Section 1. Lexical retrieval with BM25. BM25 ranks documents using term frequency saturation, inverse document frequency, and length normalization with parameters k1 and b. Typical values are k1 = 1.2 and b = 0.75. Inverted indexes make BM25 fast, and it requires no training data.',
    ],
  },
  {
    paragraphs: [
      'Section 2. Dense retrieval with embeddings. A bi-encoder maps queries and passages to vectors. Relevance is the cosine similarity between the query vector and each passage vector. Dense retrieval handles synonyms and paraphrases, but it can miss rare identifiers that never appeared during training.',
      'Normalizing all vectors to unit length lets the system use a plain dot product. For collections below one million passages, exact brute-force search over a contiguous float array is simple and fast enough on a laptop.',
    ],
  },
  {
    paragraphs: [
      'Section 3. Rank fusion. Reciprocal rank fusion combines ranked lists without calibrating scores: each list contributes weight divided by (k + rank), with k = 60 as a robust default. In our experiments hybrid fusion improved recall at ten by eleven points over BM25 alone and by seven points over dense retrieval alone.',
      'Weighted fusion lets users favour exact matching or semantic matching. Ties are broken by the best individual rank.',
    ],
  },
  {
    paragraphs: [
      'Section 4. Evaluation. Recall at k measures the fraction of relevant documents found in the top k results. Mean reciprocal rank rewards placing the first relevant document early. Normalized discounted cumulative gain at ten discounts relevant results logarithmically by position and normalizes by the ideal ordering.',
      'A small benchmark of twenty to fifty queries with expected documents is enough to catch regressions when changing chunk size, embedding model, or fusion weights.',
    ],
  },
];

const out = path.join(import.meta.dirname, '..', 'sample_vault', 'papers', 'hybrid-retrieval-primer.pdf');
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, buildPdf(pages, { title: 'A Practical Primer on Hybrid Retrieval', author: 'Cortex Sample Vault' }));
console.log(`Wrote ${out}`);
