---
tags: [architecture, software]
---
# Event Sourcing

Event sourcing stores the **sequence of state-changing events** instead of only the current state.
The current state is derived by replaying events; the event log is the source of truth.

```mermaid
sequenceDiagram
  participant UI
  participant Cmd as Command handler
  participant Log as Event store
  participant Proj as Projection
  UI->>Cmd: PlaceOrder
  Cmd->>Log: append OrderPlaced
  Log-->>Proj: OrderPlaced
  Proj->>Proj: update read model
```

## Benefits

- Complete audit trail and the ability to rebuild state at any point in time.
- New read models can be created later by replaying history.

## Costs

- Event schemas must be versioned forever.
- Eventual consistency between the log and projections.

Event sourcing is frequently combined with [[CQRS]]. #architecture
