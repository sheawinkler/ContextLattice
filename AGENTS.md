# Agent instructions

Set CONTEXTLATTICE_ORCHESTRATOR_URL and MEMMCP_ORCHESTRATOR_URL to http://127.0.0.1:8075.
Before substantial work use `contextlattice_agent_start --soft --compact`. Prefer `contextlattice_agent_adapter bootstrap --agent <profile> --project <project>` for native sessions.

## Work loop
1. Scope first. POST /memory/search or /memory/context-pack for broader tasks. Use `scripts/agent/contextlattice-pack "<task>" --project contextlattice`. Read only returned files unless blocked or incomplete.
2. Follow local conventions and run deterministic checks for affected surfaces. Use hooks for health, Git lane, environment, rebuild, leak, resources, recall and checkpoints.
3. Record decisions, failures, commands and changed assumptions with `scripts/agent/writeback --topic-path <path> --file <logical.md> --kind <kind> --stdin`.
4. Ground major handoffs and problem-solving prompts in `contextlattice_agent_session context-package --session-id <session_id> --pretty`.

## Host Lifecycle Safety
- Host supervisors, installers, schedulers, runtime start/stop paths, and recovery policy are host-lifecycle critical.
- Before merge, complete the applicable PR evidence contract and `scripts/agent/audit-host-supervisor-safety` with matching failure injection. Scheduled payload, cadence, runtime supervision or recovery changes additionally require an installed upgrade smoke under an isolated scheduler identity and at least two real scheduled intervals with identity/restart-count proof.
- One-shot bootstrap-only source changes may merge after local source checks and review using the finite bootstrap checklist; mixed changes retain the full scheduled gate. A path declaration cannot waive changed scheduled behavior. Native installed/final-artifact qualification still gates release, not bootstrap-only source merge. See `docs/host-supervisor-release-safety.md`.
- Source-guard-only changes may use the separate finite guard checklist only when every changed path is in the audit's explicit guard/companion allowlist, with full-diff peer review and affected failure-injection checks. This path-based attestation is not behavioral proof; runtime changes retain their applicable gates.
- Source tests do not prove installed behavior. Never reuse an operator scheduler label or tag a host-lifecycle change without tested rollback.

## Compaction
In scripts/agent_hooks use `contextlattice_pre_compaction_write.sh "<objective summary>"` before compaction or handoff and `contextlattice_post_compaction_read.sh` after compaction or resume. Fallback is `python3 scripts/agent_orchestration.py compaction-handoff contextlattice "<objective summary>" runbooks/context-compaction-handoff balanced`.

## Boundaries
Keep runbooks in docs or ContextLattice. Avoid duplicating shared rules. Skills cover activation, workflow, exceptions and references. Load quarantined or vendor-cache skills only for explicit audit or promotion. Preserve safety, verification and trading controls. Prioritize correctness, safety/security, maintainability, deterministic checks, convention, then brevity.
