"""Cosine similarity and brute-force nearest neighbours for normalized embeddings."""
from math import sqrt
from typing import Sequence


def l2_normalize(v: Sequence[float]) -> list[float]:
    norm = sqrt(sum(x * x for x in v))
    return [x / norm for x in v] if norm else list(v)


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = sqrt(sum(x * x for x in a))
    nb = sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def nearest(query: Sequence[float], vectors: dict[str, Sequence[float]], k: int = 5) -> list[tuple[str, float]]:
    """With unit vectors the dot product equals cosine similarity."""
    q = l2_normalize(query)
    scored = [(key, sum(x * y for x, y in zip(q, l2_normalize(v)))) for key, v in vectors.items()]
    return sorted(scored, key=lambda item: item[1], reverse=True)[:k]


if __name__ == "__main__":
    print(cosine_similarity([1, 0, 1], [1, 1, 0]))
