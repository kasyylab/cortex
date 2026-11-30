---
tags: [learning, memory]
aliases: [SRS, Spaced Practice]
---
# Spaced Repetition

Spaced repetition schedules reviews of material at **increasing intervals** so that each review
happens just before you would forget. It is the most direct countermeasure to the
[[Forgetting Curve]].

## How scheduling works

The classic **SM-2 algorithm** (Piotr Woźniak, 1987) multiplies the interval by an *ease factor*
after every successful review. A simplified version:

```python
def next_interval(previous_days: float, ease: float, quality: int) -> float:
    if quality < 3:
        return 1.0  # failed: start over tomorrow
    return previous_days * ease
```

Modern schedulers such as FSRS fit a memory model to your review history instead of using a
fixed formula.

## Tools

- **Anki** — open source flashcards with SM-2 and FSRS.
- **Mnemosyne** and **SuperMemo** — the original research tools.

## Tips

- Make cards atomic, just like [[Atomic Notes]].
- Combine with the [[Feynman Technique]]: explain before you memorize.
- Short daily sessions beat long weekly ones. #learning
