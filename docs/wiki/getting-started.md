---
title: Getting started
summary: Install ContextLattice, launch the right local profile, prove health, and complete a first context lifecycle.
eyebrow: First run
order: 2
slug: getting-started
---
# Getting started

You can try a decision review in your browser or install ContextLattice to save and recover your own work across sessions.

## Try a decision without installing

[Open the archive review](https://contextlattice.io/app.html#clarification). A teammate paused publication. A later note allows testing to continue in private. Should the next agent reopen the public download?

1. Find **Details changed** in the comparison. The decision still says to pause publication.
2. Read the new detail. Keep testing the restore in private and leave the public download closed.
3. Check the source before acting on a real handoff. This example uses sample records and makes no change to your project.

For a disconnected review, [save the offline reader](https://contextlattice.io/assets/contextlattice-offline.html). Open the saved file in your browser and choose the clarification example. You can also inspect an exported handoff there.

## Compare plans and seats

Start with the free tools for a local project. If you work with other people, [compare plans and seats](https://contextlattice.io/premium.html?compare=free%2Cteam#capabilities). Check included seats, project limits and features you would lose as well as those you would gain. The comparison shows what each plan provides. Choosing a pair leaves your subscription unchanged.

## Prerequisites

- macOS, Linux, or Windows through WSL2.
- A Compose v2-compatible container runtime.
- Git, GNU Make as `gmake`, `jq`, `rg`, `python3`, and `curl`.
- Go for the native CLI. Use the version specified by the [Go module](https://github.com/sheawinkler/ContextLattice/blob/main/services/gateway-go/go.mod).
- Enough CPU, memory, disk, and free storage for the selected profile.

Lite is the sensible first profile. Move to full or operator surfaces only when the workload needs their additional sources and the host has measured headroom.

## Install from source

Start in a parent directory with no existing `ContextLattice` checkout. If you already have an installation, preserve your work and `.env` and follow [Install or upgrade](releases.md#install-or-upgrade).

```zsh
git clone https://github.com/sheawinkler/ContextLattice.git &&
cd ./ContextLattice &&
gmake quickstart
```

Quickstart creates a missing `.env`, prompts for a profile when needed, installs the native CLI by default, starts the services and checks health and authentication. Stop if any step fails.

When setup finishes, open a new terminal or make the CLI available in this one.

```zsh
export PATH="${CONTEXTLATTICE_GLOBAL_HOME:-$HOME/.contextlattice}/bin:$PATH"
```

## Verify the runtime

Start with the unauthenticated liveness surface, then use the CLI for the complete local readiness view.

```zsh
curl -fsS http://127.0.0.1:8075/health | jq
contextlattice_adopt status --pretty
contextlattice doctor --pretty
```

`/health` proves that the orchestrator is answering. It does not, by itself, prove that every retrieval source can serve a real read. The adoption and doctor commands add configuration, storage, profile, helper, and authenticated runtime evidence.

## Integrate an existing repository

Use your target repository’s absolute path in both commands. Replace `project-atlas` with your memory project and `codex` with an installed agent profile. Start with a preview.

```zsh
cd /path/to/target/repo &&
contextlattice_adopt integrate --repo . --agents codex --project project-atlas --dry-run --pretty
```

Check the repository path, project and files in the preview. If they match your intent, apply the changes and verify the same profile.

```zsh
cd /path/to/target/repo &&
contextlattice_adopt integrate --repo . --agents codex --project project-atlas --pretty &&
contextlattice_adopt integrate --repo . --agents codex --project project-atlas --check --pretty
```

Integration writes managed instruction blocks in the target repository and preserves the surrounding text. It does not install third-party agents. See [agent profiles and shared files](https://github.com/sheawinkler/ContextLattice/blob/main/docs/agent-hooks.md) to select more profiles.

## Run the first lifecycle

Use the project name from setup. This exercise saves a sample decision to your local memory. Keep real credentials and private messages out of it. Start by checking what the agent already knows.

```zsh
contextlattice context "Which file should I review first?" --project project-atlas --pretty
```

Save a concrete next step, then ask the CLI to reconstruct the task.

```zsh
contextlattice remember "For this example, review README.md before changing the installer." --project project-atlas --pretty &&\ncontextlattice resume --project project-atlas --pretty
```

Look for the README instruction in the returned context. If it is missing, check the project and session before relying on the result. Close this example without reporting task success.

```zsh
contextlattice finish "Ended the sample handoff" --project project-atlas --no-outcome --pretty
```

For a real task, use `--success` only for a verified first attempt, `--repair` after a fix, or `--failure` if the task failed. Keep `--no-outcome` when the result is unknown.

## Alternative distribution paths

- On macOS, [install the launcher with Homebrew](https://contextlattice.io/installation.html#install-advanced) and open ContextLattice to start setup. The preview is unsigned.
- For macOS, Windows and Linux, [choose a package and check its SHA-256](https://contextlattice.io/installation.html#install-download).
- Container-only hosted experiments: follow the public deployment guidance in the repository.

After any bootstrap path, return to the verification and first-lifecycle sections above.

## Next

Read [Core concepts](concepts.md) to understand why ContextLattice separates liveness, retrieval evidence, checkpoints, and outcome feedback.
