---
tags: [architecture, software]
aliases: [Command Query Responsibility Segregation]
---
# CQRS

**Command Query Responsibility Segregation** separates the model that changes state (commands)
from the model that reads state (queries). The term was coined by **Greg Young**, building on
Bertrand Meyer's command–query separation principle.

## When it helps

- Read and write workloads have very different shapes or scale.
- Complex domains where the write model enforces invariants and read models are denormalized.

## When to avoid it

For simple CRUD applications CQRS adds accidental complexity. Start with one model and split only
when the pain is real.

CQRS pairs naturally with [[Event Sourcing]]: events update the read-side projections. #architecture
