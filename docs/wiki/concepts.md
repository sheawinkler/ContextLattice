---
title: Core concepts
summary: A concise model of continuity, scoped retrieval, evidence, continuation, corrections, and storage lanes.
eyebrow: Mental model
order: 3
slug: concepts
---
# Core concepts

A later session needs to know what changed, why it changed and what remains open. ContextLattice keeps those records together and gives the next agent a limited selection of evidence to check before acting.

## The five product pillars

- **Durable continuity** preserves objectives, decisions, constraints, and verified checkpoints across sessions.
- **Explainable retrieval** returns evidence and scope, not an unexplained text blob.
- **Portable context** lets the same mission move between supported harnesses without transcript replay.
- **Verified skill evolution** records outcomes and corrections so reusable behavior can improve under evidence.
- **Aggregate Signal** remains a controlled preview gated by independent privacy and utility review.

## Context is not a transcript

Raw conversation history is large, noisy, and often stale. A useful context packet is a bounded reconstruction of what matters now:

- the current objective;
- relevant evidence and provenance;
- constraints and risks;
- unresolved questions;
- likely next actions;
- explicit uncertainty.

This shape gives the receiving agent something it can inspect rather than something it must blindly trust.

## When a decision changes

A clarification adds a condition to an existing decision. Imagine a team has paused publication. If a reviewer says private testing can continue, the public release stays on hold. The [decision example](https://contextlattice.io/app.html#clarification) shows the original rule and its new detail together.

When a decision is retracted, the reader hides the withdrawn guidance. If the latest evidence is incomplete or two records conflict, check the source before acting. An older instruction can still appear in a historical record.

## Projects, topics, and sessions

A **project** is the durable top-level scope used by the normal CLI lifecycle. A **topic path** narrows memory inside that project. A **session** tracks the live objective and its retrieval, checkpoint, correction, and completion events.

Use stable project names. Create narrower topics when a repository, incident, release, or customer thread would otherwise collide with unrelated work.

## Retrieval modes

Start with the least expensive mode that can answer the task.

1. **Fast** favors the fast-now sources for narrow engineering loops.
2. **Balanced** mixes immediate results with measured continuation and is the normal broad-read posture.
3. **Deep** widens recall for audits, migrations, and root-cause work.

Slow sources may continue after the first bounded answer. Continuation tokens and events let clients receive that depth without making every interaction wait for the slowest dependency.

## Liveness, readiness, and real retrieval

These are separate claims:

- `/health` says the orchestrator can answer a liveness request.
- Authenticated status and doctor output describe dependency and configuration posture.
- A bounded write/search or context-pack proof demonstrates the actual retrieval path.

A healthy container is useful evidence, but it is not a substitute for a real readback when retrieval correctness matters.

## Evidence and provenance

High-value records carry enough context to be checked later: source identity, project, topic, file or artifact, timestamps, and the command or observation that produced the conclusion. Memory without provenance should be treated as a lead, not a confirmed fact.

## Outcomes and corrections

`contextlattice finish` closes a session. Use `--success` only when the first attempt passed. Use `--repair` after a fix or `--failure` if the task failed. When the result is unknown, use `--no-outcome`. `contextlattice correct` labels retrieved context as useful, wrong, stale, or superseded. These signals close the loop without pretending that model confidence is ground truth.

## Local-first storage posture

The local-lite profile uses topic rollups and Qdrant. Rollups summarize a topic, while Qdrant supports searching for related records. Start here for a local project. Full and operator profiles can add more sources.

Keep the durable record and its source together. Check the project and topic before reusing a result. If a source was unavailable, call out that gap in the next handoff.

## Next

Use the [CLI reference](cli.md) for the normal workflow, or move to [Integrations](integrations.md) when an application needs HTTP or MCP.
