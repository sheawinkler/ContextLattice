# Continuity Zero

Open an agent. Already there.

Continuity Zero turns the current repository and one unambiguous active objective into a bounded `continuity_zero.v1` manifest. It binds the session packet, latest checkpoint, effective Agent Fit profile, eligible preparation artifact, ownership scope, repository and commit identity, Context Passport provenance, optional Context Mesh grant, known risks, and the next useful move.

## Save the next step

Use a source build whose `contextlattice remember --help` lists `--next-action`, with a running gateway. Older versions can accept the flag without recording it. Run these commands in the same directory on a checked-out branch with a commit. Replace the sample project, goal, decision and next step with your own.

```zsh
contextlattice remember "The owner paused the export." \
  --project harbor \
  --objective "Review the harbor manifest." \
  --next-action "Check the owner's revised delivery date."
contextlattice continuity-zero --project harbor --output "$HOME/harbor-handoff.json"
```

`remember` writes the note and records a checkpoint on a matching session. With no session selected, it can start one for the stated goal. Set `CONTEXTLATTICE_AUTO_SESSION_DISABLED=1` to prevent automatic creation. To choose a session, run `contextlattice session start "Review the harbor manifest." --project harbor` once and pass its returned `--session-id` to both commands. Keep the caller identity consistent. Use `--file` to give independent notes distinct names. The default checkpoint file is updated in place.

Use the same `--project` in both commands or set `CONTEXTLATTICE_PROJECT`. Without either, the note defaults to the `contextlattice` project and the export derives a project from Git. An explicit `--repo` or a detected Git origin is sent without extra directory aliases. Use the full `owner/repo` for a remote. If you previously identified a renamed checkout by its directory alone, check that session before starting a new one. Without a remote, only local names are available. Check the project and session explicitly if names repeat.

Keep the owner-only export outside version control. A successful file write alone says nothing about the decision. Read the exported file and confirm `decision` is `ready`, the selected session and Git revision match, the checkpoint is present and the next step is what you wrote. Review any risks. Check local edits separately.

- Use one line of up to 720 UTF-8 bytes for the next step. A plain note never advances the revision evidence. After a new commit, verify the decision before recording a fresh step. An explicit session pin still applies.
- If you changed directory, branch, origin or task, select the right session before writing. A preflight checks retained ownership. The write and event are separate requests. After an interrupted write, check both the note and the session before retrying.
- When more than one retained objective fits, use an explicit session ID. The file lists at most 128 choices and indicates when there are more.
- The checkpoint view compares ownership without including paths, objectives or history. Older gateways may return a full authorized session instead. Session writes can include local ownership details. Use only your trusted gateway.

## Export an existing session

Run this from the repository you want to resume.

```zsh
contextlattice_continuity_zero \
  --project contextlattice \
  --agent codex \
  --output "$HOME/continuity-zero.json" \
  --pretty
```

The CLI derives the Git origin, repository aliases, branch, and commit with argv-list subprocess calls. It strips URL credentials before reducing remotes to repository identity, and it does not send the current working directory or any local path to the gateway. When `--output` is present, it atomically writes the manifest with owner-only permissions.

Use `--session-id` when more than one active objective is possible. Optional `--passport-id` and `--mesh-grant-id` make provenance selection explicit.

## Compare saved sessions locally

Use [Open handoff](https://contextlattice.io/app.html#session) or the downloaded offline edition to read a private `continuity_zero.v1` JSON file. The browser checks its content fingerprint locally. A matching hash cannot prove who created the file. The reader does not contact your gateway, execute a command, or add session details to an evidence brief.

Open the later file first, then choose **Add earlier handoff**. Compare the goal, next step, checkpoint, state, risks and Git revision. The reader uses export and event times, including fractional seconds. The project, repository fingerprints, branch, session, agent and harness must match. Use full revisions. If one file uses a different set of directory aliases, review each file separately.

**Compare with your Git checkout** checks the owner/repository name, current branch and complete commit you enter. It cannot inspect your checkout, detect uncommitted edits or confirm that a session is still active. A directory-only reference cannot establish a repository owner. Recheck the live session separately, especially when a gateway has changed or a file comes from another person.

## Decision Contract

`ready` requires one fresh, non-terminal, ownership-visible session whose project, agent identity, harness, repository, branch evidence, and recorded commit agree with the current request.

`abstain` means ContextLattice found no safe unique answer. Common reasons include multiple active objectives, no active session, or missing repository, branch, or commit evidence during implicit selection.

`rejected` means an explicitly selected session cannot prove continuity, including stale sessions, absent or mismatched repository, branch, or commit evidence, unsupported harness, expired or invalid Passport, or revoked Context Mesh grant.

Missing optional profile, preparation, Passport, or checkpoint evidence remains visible as a risk. It is never silently invented.

## Safety Boundary

The public route is advisory. It does not:

- create a hidden session;
- execute a model or runner;
- mutate files, worktrees, Git, or ordinary memory;
- push or transport a manifest;
- return or transmit local paths.

The manifest asks the consuming agent to checkpoint meaningful progress after use so durable memory advances with the work.

## Entitled Automation

Starter, Team, Operator, and Enterprise runtimes can govern explicit external-adapter intents at `/memory/continuity-zero/governance`.

Supported operations are:

- `configure`: set allowed intent modes, harnesses, and a bounded pending limit;
- `enqueue`: record an approved `push` or `workspace_prepare` intent bound to the exact manifest digest, adapter, and expiry;
- `complete`: attach the external adapter's terminal receipt as `delivered`, `failed`, or `canceled`;
- `rollback`: disable or restore a bounded policy version and cancel every pending intent;
- `status`: inspect policy, intents, immutable receipts, and bounded-store health.

Every mutation requires `operator_approved=true`, an expected generation, an idempotency key, and a reason. State is owner-only and atomically persisted. Receipts are hash-linked. The gateway records intent and proof only; the external adapter owns delivery and workspace preparation.

Public builds contain the manifest and CLI. Paid artifacts add the governed intent lifecycle, while production authorization remains fail-closed.
