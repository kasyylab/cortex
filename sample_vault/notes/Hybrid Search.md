---
tags: [ai, retrieval, search]
---
# Hybrid Search

Hybrid search combines **lexical** and **semantic** retrieval.

## Lexical: BM25

BM25 scores documents by term frequency, inverse document frequency, and document length
normalization. It excels at exact names, codes, and rare words, and needs no model. SQLite's FTS5
module ships a BM25 implementation.

## Semantic: dense vectors

[[Vector Embeddings]] map text into a vector space where similar meanings are close. Cosine
similarity finds passages that are related even when they share no words — for example
"memory decay" and "forgetting".

## Fusion

Scores from the two retrievers are not comparable, so ranks are fused instead. The standard
choice is [[Reciprocal Rank Fusion]]. Hybrid retrieval consistently beats either retriever alone
on benchmarks such as BEIR. See also [[Retrieval Augmented Generation]]. #search
