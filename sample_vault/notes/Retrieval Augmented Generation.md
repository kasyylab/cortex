---
tags: [ai, retrieval]
aliases: [RAG]
---
# Retrieval Augmented Generation

Retrieval-augmented generation (**RAG**) answers questions by first retrieving relevant passages
from a knowledge base and then asking a language model to answer *using only those passages*.
It was introduced by Lewis et al. (2020).

## Pipeline

1. **Ingest**: parse documents, split them into chunks, and embed each chunk.
2. **Retrieve**: run [[Hybrid Search]] over the chunks for the user question.
3. **Augment**: place the top chunks into the prompt with numbered citations.
4. **Generate**: the model answers and cites sources like `[1]`.

## Chunking matters

Chunks should follow document structure — headings in Markdown, pages in PDFs, logical blocks in
code. A chunk should never cut a code block in half. Small, focused chunks (compare
[[Atomic Notes]]) produce sharper [[Vector Embeddings]].

## Grounding

To limit hallucination, a *strict grounding* prompt tells the model to refuse when the context
lacks evidence. Verifiable citations let the reader check every claim. #ai
