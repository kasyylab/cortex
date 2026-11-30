---
tags: [ai, retrieval, search]
aliases: [RRF]
---
# Reciprocal Rank Fusion

Reciprocal Rank Fusion (**RRF**) was proposed by **Cormack, Clarke, and Büttcher (2009)**. It merges
several ranked lists using only the rank of each document:

$$\mathrm{RRF}(d) = \sum_{i} \frac{w_i}{k + r_i(d)}$$

where $r_i(d)$ is the 1-based rank of document $d$ in list $i$, $w_i$ is an optional weight, and
$k$ is a smoothing constant, usually **60**.

## Properties

- No score calibration needed: BM25 scores and cosine similarities never get compared directly.
- A document ranked highly by several retrievers wins over one ranked first by only one.
- Larger $k$ flattens the influence of top ranks.

## Example

A chunk ranked 1st lexically and 3rd semantically scores $1/61 + 1/63 \approx 0.0323$.

Cortex shows `lexicalRank`, `vectorRank`, and `rrfScore` for every result. An implementation is
in `code/rrf.ts`. Part of [[Hybrid Search]].
