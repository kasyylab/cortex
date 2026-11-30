---
tags: [ai, math]
aliases: [Embeddings]
---
# Vector Embeddings

An embedding model turns text into a fixed-length vector of floating point numbers, for example
768 dimensions for `nomic-embed-text`. Texts with similar meaning land near each other.

## Cosine similarity

$$\cos(a, b) = \frac{a \cdot b}{\lVert a \rVert \, \lVert b \rVert}$$

If every vector is **L2-normalized** once at indexing time, cosine similarity reduces to a dot
product, which is fast to compute over a contiguous `Float32Array`. A Python version lives in
`code/cosine.py`.

## Practical notes

- Changing the embedding model requires re-embedding everything; vectors from different models
  are not comparable.
- Prefix the chunk with its heading breadcrumb to give the model context.
- Brute-force search over tens of thousands of vectors takes only milliseconds.

Embeddings power the semantic half of [[Hybrid Search]].
