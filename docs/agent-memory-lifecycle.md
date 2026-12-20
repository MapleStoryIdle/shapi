# Agent memory lifecycle

SHAPI uses a two-gate lifecycle for inferred memory:

```text
safe observation -> candidate -> active -> stale/ignored
```

## Candidate gate

A single managed `success` observation may become a project-scoped candidate
after the nightly review when it passes the existing safe-text, scope, conflict,
capacity and reusable-result checks. Candidates are not automatically injected.
They are visible only to an explicit review/search request and are marked as
`candidate` in the Growth Center.

## Promotion

An explicit `used` feedback decision, or the owner's positive Growth Center
feedback, promotes a candidate. Promotion removes the quarantine flag, marks it
as learned, sets a rolling lifetime and extends the lifetime on later positive
use. Deliberate adoption is the only reinforcement signal; retrieval, a probe,
or text overlap is not treated as proof.

## Forgetting

- Candidates expire after 14 days by default.
- A candidate that was offered but never adopted for 14 days is retired.
- Two explicit `irrelevant` decisions retire a candidate immediately.
- Existing learned rolling memories retain the established 30-day idle and
  rejection-day policy.
- Retirement is a reversible `ignored` state first; it is not an immediate hard
  delete.

## Safety and scope

Candidate creation still rejects credentials, commands, paths, permissions,
deployment instructions, temporary instructions and cross-project bindings.
Candidates never enter automatic injection. Scope is preserved during
promotion; feedback cannot broaden a project memory to global.

## Observability

The runtime and Growth Center expose candidate status and existing daily
feedback counters (`offered`, `adopted`, `irrelevant`, `skipped`). Nightly probes
remain synthetic quality checks and do not count as real use or promotion.

