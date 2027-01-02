---
title: CLI reference
summary: The primary commands for context, resume, remember, correct, finish, adoption, proof, and capability discovery.
eyebrow: Primary interface
order: 4
slug: cli
---
# CLI reference

The CLI is the primary ContextLattice interface. It keeps scope, evidence, corrections, and completion explicit while hiding lower-level adapter plumbing during ordinary work.

## Normal task lifecycle

```zsh
contextlattice context "<task>" --project <project> --pretty
contextlattice resume --project <project> --pretty
contextlattice remember "<checkpoint>" --project <project> --pretty
contextlattice correct "<note>" --category useful
contextlattice finish "<verified result>" --project <project> --success --pretty
```

Use one stable project name throughout a task. A pending sample links the retrieved context to your next outcome report.

## Context

```zsh
contextlattice context "prepare the next release" --project contextlattice --pretty
```

This is the default pre-planning read. It returns a bounded `agent_packet.v1` with the objective, ranked evidence, uncertainty, risks, and next action. Use raw or file output only when a programmatic consumer needs it.

## Resume

```zsh
contextlattice resume --project contextlattice --pretty
```

Resume reconstructs the latest bounded objective state. It is preferable to replaying an entire transcript into a new session.

## Remember

```zsh
contextlattice remember "local gates passed at commit abc123" --project contextlattice --pretty
```

Persist decisions, verified results, blockers, and exact next actions. Do not use checkpoints as a dumping ground for logs or speculative narration.

## Correct

```zsh
contextlattice correct "the referenced branch was superseded" --category superseded
```

Available correction categories include `useful`, `wrong`, `stale`, and `superseded`. A correction should explain the evidence mismatch clearly enough that a later retrieval can avoid repeating it.

## Finish

```zsh
contextlattice finish "release built and smoke-tested" --project contextlattice --success --pretty
```

Use `--success` only when the first attempt passed. Use `--repair` after a fix or `--failure` if the task failed. When the result is unknown, use `--no-outcome`.

```zsh
contextlattice finish "waiting for review" --project contextlattice --no-outcome
contextlattice finish "passed after two retries" --project contextlattice --repair --retry-count 2
```

These commands illustrate separate sessions. Count only observed retries. A reported result still needs independent verification before it can support a claim about agent performance.

**Version note**  The v5.2.0 CLI can infer success from a plain `finish`. It can also score a pending sample when you use `correct`. Use an explicit flag and report the task result before rating individual memories on that version.

In the updated source, a plain `finish` closes the session and returns `skipped_unreported` when a sample is pending. A correction rates only the retrieved evidence. A usage-only report records cost information and consumes the sample, so include any known result in the same report. New reports need a consistent boolean first-pass result to count toward calibration. Only reported retry counts contribute to the retry average. The gateway exposes their count as `observed_retry_sample_count`. Existing records retain their original values, including zeros that older clients supplied by default.

## Readiness and adoption

```zsh
contextlattice doctor --pretty
contextlattice_adopt status --pretty
contextlattice_adopt profiles
contextlattice_adopt proof --agents codex --skip-provider-smoke --pretty
```

Use doctor when runtime readiness is unclear. Use adoption commands when a new machine, account, or repository needs profile-aware integration.

## Agent integration

```zsh
contextlattice_adopt integrate \
  --repo . \
  --agents codex,claude-code,opencode,hermes-agent,hermes-ultra,omp,mercury-agent,pi,droid \
  --check \
  --pretty
```

Remove `--check` to write or update managed instruction blocks. Existing user-authored content outside those blocks is preserved.

## Capability discovery

```zsh
contextlattice_skills_index search "browser automation" --pretty
contextlattice_skills_index discover "browser automation" --pretty
contextlattice_skills_index stage owner/repo@skill --pretty
contextlattice_skills_index refresh --due --pretty
contextlattice_skills_index promote owner/repo@skill --yes --pretty
contextlattice_agent_adapter profiles
```

`search` scans configured active roots without loading every skill body into startup context. `discover` normalizes results from Vercel's `npx skills find` without installing them. `stage` clones a bounded GitHub-backed source into quarantine, records its commit and digest, and scans for secrets and hazardous instructions. `refresh --due` updates registered quarantine candidates only; it never changes active skills. `promote` is the only activation path and requires `--yes`. Review findings additionally require `--accept-review`; collisions require `--replace` and preserve the previous directory as a recoverable backup.

The default refresh interval is 24 hours (`CONTEXTLATTICE_SKILLS_REFRESH_INTERVAL_HOURS`). Invoke `refresh --due` from an operator-owned scheduler when periodic checks are desired; ContextLattice does not create a background job implicitly.

## Skill efficacy review

```zsh
contextlattice_agent_tools skill-evolution usage-record --payload-file usage-stage.json
contextlattice_agent_tools skill-evolution efficacy-review --payload-file review.json
```

A usage receipt advances through `searched`, `selected`, `invoked`, and
`verified_outcome`. Search affects discoverability only. Efficacy requires the
same project, agent, and session in both the Utility Ledger and a matching
session outcome event. Reviews can retain, abstain, or create an inactive
bounded-note, revision, or retirement candidate. They never edit or activate
an installed skill, and third-party improvements remain local-overlay or
upstream-PR candidates.

Notes and revisions require three verified baseline uses, three disjoint
exact-matched holdouts, positive utility lift, no material regression, an exact
current skill digest, novelty, and fixed size limits. See the
[full receipt and review contract](https://github.com/sheawinkler/ContextLattice/blob/main/docs/skill-efficacy-review.md).

## Advanced packets and traces

```zsh
contextlattice_synthesis_pack "release risk" --project contextlattice --pretty
contextlattice_agent_trace --session-id <session-id>
contextlattice_agent_trace --session-id <session-id> --preset proof
contextlattice_agent_trace --session-id <session-id> --preset export
```

Use a synthesis pack when a decision spans several sources. It puts the findings, constraints and unanswered questions together so you can check which source supports each claim.

To share a trace for review, use `--preset export` for Markdown output. Check the trace for private text and local paths before sharing. Missing links indicate where the record is incomplete.

## Exit discipline

Interactive terminals default to readable output; pipes and redirected output stay compact for automation. Override with `CONTEXTLATTICE_CLI_OUTPUT=pretty|compact`, `--pretty`, or `--raw`. Commands should still be judged by their exit status and concrete fields. Keep secrets out of pasted examples and logs.
