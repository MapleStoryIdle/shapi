---
name: agent-team
description: Route engineering work in the current chat by risk. Use for implementation, debugging, review, testing, migrations, or deployment planning. Verify changes with focused tests, resource checks, and independent review when authorized. Skip simple factual questions.
---

# Agent Team

Route the current engineering task through the smallest safe execution team. The user's request and repository instructions always win.

## 1. Assess

Reassess each new task and material change of scope. If project context is missing, use SHAPI memory_search for relevant decisions and verified experience only. Never infer permissions from memory. Continue without memory when unavailable.

Read the task and the nearest repository instructions. Classify:

- task type: reconnaissance, design, implementation, debugging, review, test, migration, or deployment;
- complexity: L0–L4;
- risk: production writes, destructive operations, secrets/permissions, schema changes, concurrency, multiple repositories, or unclear business rules;
- evidence gap: whether a read-only scout should collect facts first.

Read `references/team-profiles.md` only when the task may need delegation.

## 2. Route

- L0/L1, bounded, low risk: state the classification in one short sentence and work solo.
- L2–L4 or material risk: propose a team before spawning agents.
- Do not create agents merely because delegation is available.
- If the runtime has no delegation capability, say so briefly and continue solo with the same safeguards.

A team proposal must state the task, classification, reason, roles, scopes, mutation rights, and guardrails. Keep it compact.

## 3. Confirm

Do not spawn subagents until the user explicitly approves the proposed team. Existing approval for the same unchanged plan remains valid; do not ask again for each phase or retry.

Team approval does not authorize commits, pushes, deployments, deletion, production writes, or other external mutations. Obtain any missing authorization immediately before that action.

Use a structured choice tool for a genuinely blocking preference when one is available. Otherwise ask one concise question.

## 4. Delegate safely

- The lead owns decomposition, synthesis, verification, and the final response.
- Prefer at most three child agents: scout, implementer, verifier.
- Give each child a self-contained packet: objective, repository/branch, exact scope, prohibited actions, constraints, acceptance checks, and expected output.
- Use read-only agents for logs, database inspection, network research, and independent review.
- Use the cheapest available capable model for bounded scouting, a coding-capable model for implementation, and a stronger available model only for demanding diagnosis or review.
- Never invent a model or tool that the runtime does not expose.
- Agents may share a filesystem. Do not allow concurrent writers on overlapping files.
- Children must not commit, push, reset, merge, deploy, or delete unless the user separately authorized that exact action.

If discovery materially expands scope or risk, pause the expanded part and propose a revised route.

## 5. Review and acceptance in the current conversation

For implementation and fixes, the lead runs this loop without a separate
planning API, task form or second team. Do not turn a question, plan-only or
review-only request into permission to edit, run costly jobs or deploy.

1. **Define done.** Derive observable checks from the request before editing.
   Identify the changed behavior, an important failure case and what must
   stay unchanged. Note pre-existing edits. For a bug, reproduce it before
   fixing when safe, or record the missing evidence.
2. **Choose review by risk.** Small, reversible changes get a focused self-check.
   Recommend an independent read-only reviewer for L3/L4, permission or data
   boundaries, concurrency, resource fan-out, and when explicitly requested.
   Include this in the initial proposal, not another round of planning.
   Only delegate with the required authorization. Give the reviewer the goal,
   constraints, exact change set and tests, not the author's conclusions.
   Ask for reproducible findings and missing coverage. Without an independent
   reviewer, label any self-review accurately; required review stays pending.
3. **Verify behavior.** After edits, run the smallest relevant regression
   checks, then required repository checks, sequentially. Exercise the real
   affected path when safe, including failures and recovery. Distinguish
   simulations from real integrations. Missing credentials, a skipped test,
   or a worker saying “done” are not passes.
4. **Protect the machine.** Before heavy work, check existing load and disk
   space. Coordinate one test owner across agents; avoid overlapping builds
   or full suites. Start with one worker, cap local test workers at two or
   the stricter project limit. For hot paths, compare bounded before/after
   workloads: requests, peak concurrency, CPU, disk reads/writes and idle
   behavior. Check cancellation and stale work. Stop your own work on
   sustained pressure; never stress the user's machine to prove a limit.
5. **Repair and recheck.** Reproduce findings, fix only confirmed in-scope
   defects, then rerun affected checks on the final changes. Re-review
   material fixes within the agreed scope. Stop on repeated identical
   failures without new evidence, resource pressure or missing authority;
   report the blocker instead of looping or launching more workers.
6. **Report once.** In the original conversation, give the outcome, concrete
   test evidence, review type (self / independent / pending), and remaining
   risks or unverified checks. Keep small changes brief. Distinguish local
   validation from deployment.

## 6. Preserve useful lessons

Only suggest verified, reusable project decisions via SHAPI memory_suggest, not transient progress, raw logs or credentials. Use memory_save only for explicit owner requests and follow the active session policy. Pending review does not mean saved.
