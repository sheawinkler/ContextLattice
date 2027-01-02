# ContextLattice

<p align="center">
  <a href="https://contextlattice.io/" target="_blank" rel="noopener noreferrer">
    <img src="docs/readme/contextlattice-editorial-hero.png" alt="ContextLattice editorial website hero showing a live local context field" width="100%" />
  </a>
</p>

<p align="center">
  <strong>Open an agent. Already there.</strong>
</p>

<p align="center">
  The local-first intelligence layer that gives AI agents durable continuity, explainable retrieval, portable context, and verified learning across harnesses.
</p>

<p align="center">
  <a href="#quickstart"><img src="https://img.shields.io/badge/Interface-CLI%20First-111111?style=for-the-badge" alt="CLI first"></a>
  <a href="https://github.com/sheawinkler/ContextLattice/releases/tag/v5.2.0"><img src="https://img.shields.io/badge/Release-v5.2.0-292929?style=for-the-badge" alt="ContextLattice v5.2.0"></a>
  <a href="#quickstart"><img src="https://img.shields.io/badge/Runtime-Local%20First-404040?style=for-the-badge" alt="Local-first runtime"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-575757?style=for-the-badge" alt="Apache License 2.0"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#connect-your-agents">Agent setup</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="https://contextlattice.io/docs/">Docs</a> ·
  <a href="https://contextlattice.io/updates.html">Updates</a>
</p>

[**Try a note in your browser**](https://contextlattice.io/app.html#write) · [**Install free**](#quickstart) · [**Compare plans**](#choose-a-plan)

## Stop replaying the brief

Models can reason. Harnesses can act. Neither reliably retains the mission when a chat, model, tool, account, or computer changes.

ContextLattice gives that work a durable, inspectable context layer. It reconstructs the active objective, selects the evidence that matters, carries it safely, and records what actually worked—without turning every prompt into a transcript dump or making cloud storage mandatory.

| Capability | What changes |
| --- | --- |
| **Durable continuity** | Reopen the objective, decisions, repository state, risks, proof, and next move as one bounded packet. |
| **Explainable retrieval** | Rank evidence by impact per token and expose source coverage, omissions, opposition, degradation, and receipts. |
| **Portable context** | Move signed, least-privilege continuation across agents and machines while keeping execution and transport caller-owned. |
| **Verified skill evolution** | Discover skills without loading every file, evaluate repeated wins on holdouts, and require review before promotion. |
| **Privacy-bounded Aggregate Signal** | Learn from explicitly opted-in, clipped statistics while raw memory remains local; production activation stays hard-blocked pending independent privacy and utility review. |

The **CLI is the primary interface**. The dashboard makes behavior and proof visible. HTTP and MCP are companion integration surfaces for applications and harnesses.

## How it works

| Stage | ContextLattice does |
| --- | --- |
| **01 · Reopen** | Reconstructs the one active mission from durable checkpoints and current state. |
| **02 · Select** | Retrieves high-signal evidence into a compact Context Pack with provenance. |
| **03 · Move** | Carries signed, bounded context through Agent Packets, Passports, and encrypted continuation envelopes. |
| **04 · Earn** | Records outcomes and promotes reusable behavior only after deterministic proof and human approval. |
| **05 · Compound** | Improves future retrieval while preserving corrections, contradictions, freshness, and retirement semantics. |

ContextLattice does not replace your agent harness, choose goals from retrieved text, or execute imported context. Local tools remain execution surfaces; memory and remote content remain evidence.

[**Follow the evidence.**](docs/evals/evidence-chain-2026-11.md) Inspect the proof chain, dated results, public reproduction paths, and the claims those results do not establish.

## Choose a plan

**Hosted checkout is paused.** Try the [free editor](https://contextlattice.io/app.html#write) without installing anything. Save “Release parcel1048 on Friday.” Open that file, select **Edit a copy**, and change it to “Hold parcel1048 for approval.” Search for `parcel1048` and check which version the handoff cites.

Already have the CLI? [Check a handoff](https://contextlattice.io/pilot.html) in two fresh projects. The reply should cite the decision you saved and leave the empty project unanswered. Keep using the [free local edition](#quickstart) if it covers your workflow.

| What do you need? | Plan | USD per month / year | Ask on GitHub |
| --- | --- | --- | --- |
| I run one workspace and need protected downloads. | Starter | $24 / $240 | [Ask about Starter](https://github.com/sheawinkler/ContextLattice/issues/new?template=plan-request.yml&plan=Starter&title=%5BPlan+request%5D+Starter) |
| We share agent work across a team of up to five. | Team | $99 / $990 | [Ask about Team](https://github.com/sheawinkler/ContextLattice/issues/new?template=plan-request.yml&plan=Team&title=%5BPlan+request%5D+Team) |
| I need advanced runtime controls and analytics. | Operator | $299 / $2,990 | [Ask about Operator](https://github.com/sheawinkler/ContextLattice/issues/new?template=plan-request.yml&plan=Operator&title=%5BPlan+request%5D+Operator) |
| We need organization controls and SCIM. | Enterprise | Custom | [Ask about Enterprise](https://github.com/sheawinkler/ContextLattice/issues/new?template=plan-request.yml&plan=Enterprise&title=%5BPlan+request%5D+Enterprise) |

[Compare features](https://contextlattice.io/premium.html) or ask a maintainer about availability and a pilot. Each link opens a draft **public GitHub issue**. Review it before you submit. Leave out personal details, project data, logs and payment information. A request creates no order or subscription. Confirm availability for your platform before paying.

## Quickstart

Use macOS, Linux or Windows through WSL2 with a Compose v2-compatible container runtime. Install Git, `gmake`, `jq`, `rg`, `python3`, `curl`, and [Go for the native CLI](services/gateway-go/go.mod). The tested macOS baseline uses OrbStack through its explicit Docker context; see the [container runtime decision](docs/runtime/container-runtime-decision.md).

### 1. Install

Use a fresh checkout. If you already have ContextLattice, back up local changes, data and `.env` and follow the [upgrade guide](docs/wiki/releases.md#install-or-upgrade).

```zsh
git clone https://github.com/sheawinkler/ContextLattice.git &&
cd ./ContextLattice &&
gmake quickstart
```

`gmake quickstart` is the prescribed technical install path; installers are bootstrap alternatives. The command prepares environment wiring, asks for a runtime profile, launches the selected local stack, and validates initial readiness.

### 2. Verify the runtime and retrieval path

After setup succeeds, open a new terminal or run `export PATH="${CONTEXTLATTICE_GLOBAL_HOME:-$HOME/.contextlattice}/bin:$PATH"` in the current one.

```zsh
curl -fsS http://127.0.0.1:8075/health | jq
contextlattice doctor --pretty
contextlattice state status --pretty
contextlattice context "verify this ContextLattice installation" \
  --project contextlattice \
  --pretty
```

Healthy containers are only the first check. The state command verifies the canonical gateway-owned storage inventory; the final command exercises the actual context path and reports source coverage, degradation, evidence, and next actions. Existing installs can use the explicit, reversible procedure in [gateway state migration](docs/runtime/gateway-state-root.md).

For a fuller lifecycle proof from the repository:

```zsh
scripts/agent/agent-runtime-proof-pack --pretty
scripts/agent/agent-adoption-proof-matrix \
  --skip-provider-smoke \
  --progress \
  --pretty
```

### 3. Update Without Reinstalling

For a managed installer release, check first and then apply through the same
verified installer path:

```zsh
contextlattice update --check --install-dir /path/to/managed-install
```

Review the version, install directory and backup before applying.

```zsh
contextlattice update --apply --install-dir /path/to/managed-install
```

Normal apply checks running-runtime readiness and refreshes agent tools. Source
checkouts keep their explicit Git/quickstart upgrade procedure; the updater never
overwrites a checkout or crosses from paid to public. Windows applies its native
MSI. See the [CLI update guide](docs/cli-updates.md) for scope and recovery.

## Connect your agents

Already running the CLI? [Install a native recall plugin or skill](integrations/agent-plugin/README.md)
for Codex, Claude Code, Prime Agent, Mercury, or Hermes Ultra. Python Hermes can
instead [select ContextLattice as its memory provider](integrations/hermes-memory-provider/README.md).
Neither path installs the agent itself.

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

[See the profile list and shared files](docs/agent-hooks.md). Older binaries
may replace other profiles in a shared file. Review existing entries first.

The integration command writes bounded managed blocks while preserving existing instruction text. It does **not** install Codex, Claude Code, OpenCode, Hermes, OMP, Mercury, Pi, Droid, or another third-party agent harness.

External provider discovery is network-free. Provider execution remains explicit and caller-authorized; see the [external-provider boundary](docs/runtime/external-provider-auth-boundary.md).

If an agent is performing the installation, it should follow the quickstart directly, avoid cloning a second checkout when already inside one, report the exact failing command and path, and rerun the deterministic check after any repair.

## The daily agent loop

```zsh
# Confirm readiness when the environment is uncertain.
contextlattice doctor --pretty

# Retrieve scoped context before substantial work.
contextlattice context "debug the current release regression" \
  --project contextlattice \
  --pretty

# Save concise, durable progress.
contextlattice remember \
  "Root cause verified; regression test added; focused checks pass." \
  --project contextlattice \
  --pretty

# Resume without replaying the transcript.
contextlattice resume --project contextlattice --pretty

# Repair stale or wrong recall without silently rewriting history.
contextlattice correct \
  "The prior deployment record is stale." \
  --category stale \
  --project contextlattice \
  --pretty

# Use --success only for first-pass success. Choose --repair after a fix,
# --failure for a failed task, or --no-outcome when the result is unknown.
contextlattice finish \
  "Tests passed on the first attempt." \
  --success \
  --project contextlattice \
  --pretty

# Project the next bounded move or bind a completed response to durable proof.
contextlattice_continuous_cognition status "prepare the next verified move" \
  --project contextlattice --session-id <session-id> --agent-id codex_gpt5 \
  --task-id <task-id> --objective-id <objective-id> --as-of <rfc3339> --pretty
contextlattice_continuous_cognition evaluate "verify the completed response" \
  --project contextlattice --session-id <session-id> --agent-id codex_gpt5 \
  --task-id <task-id> --task-identity-id <task-identity-id> --as-of <rfc3339> --pretty

# Prepare context for an external worker without exposing its one-shot claim.
contextlattice agent-fit context-prep-schedule --project contextlattice \
  --session-id <session-id> --agent-id codex_gpt5 --payload-file prep-request.json --raw
contextlattice agent-fit context-prep-claim --project contextlattice \
  --session-id <session-id> --agent-id codex_gpt5 --prep-id <prep-id> \
  --worker-id <worker-id> --claim-token-file prep.claim --raw
contextlattice agent-fit context-prep-complete --project contextlattice \
  --session-id <session-id> --agent-id codex_gpt5 --prep-id <prep-id> \
  --claim-token-file prep.claim --payload-file prep-artifact.json --raw
contextlattice agent-fit context-prep-use --project contextlattice \
  --session-id <session-id> --agent-id codex_gpt5 --prep-id <prep-id> \
  --task-id <task-id> --effective-profile-digest <sha256-digest> \
  --source-generation <generation> --raw
```

Continuous Cognition is advisory-only: each invocation makes one bounded
request, returns opaque evidence references, and never dispatches a runner or
performs an external mutation. Context-preparation claims stay in an owner-only
file and cross the completion/failure boundary only through the protected
header; successful explicit use consumes the artifact once.

Find a capability without loading every skill body:

```zsh
contextlattice_skills_index search "browser automation" --pretty
```

The active Skills Index scans configured Codex, Hermes, Hermes Ultra, and shared
agent roots read-only. It reports each harness and root inventory separately,
collapses byte-identical `SKILL.md` files by SHA-256 digest while retaining every
source path as provenance, and requires discriminating query-term coverage
instead of ranking generic words such as `skill`, `index`, or `agent`.
Quarantine discovery remains separate, read-only by default, and never
auto-promotes retrieved content.

## Architecture

<table>
  <tr>
    <td width="50%">
      <a href="https://contextlattice.io/architecture.html">
        <img src="docs/public_overview/assets/architecture-service-map.svg" alt="ContextLattice service map" width="100%" />
      </a>
    </td>
    <td width="50%">
      <a href="https://contextlattice.io/architecture.html">
        <img src="docs/public_overview/assets/architecture-retrieval-flow.svg" alt="ContextLattice retrieval and learning flow" width="100%" />
      </a>
    </td>
  </tr>
</table>

The default local control path is:

```text
Agent or application
        │
        ▼
ContextLattice CLI / HTTP / MCP
        │
        ▼
Gateway :8075
        ├── durable write and outbox fanout
        ├── scoped retrieval and source receipts
        ├── session, objective, graph, and outcome state
        └── dashboard-visible proof and operations
```

Writes are validated and durably persisted before fanout. Retrieval merges the available sources, ranks bounded evidence, and reports missing or degraded coverage instead of hiding it.

The active application path is Go and Rust. Python remains in build, development, migration, and audit tooling rather than the live request path. The exact runtime and toolset choices are recorded in the [v4 runtime decision](docs/runtime/v4-runtime-toolset-decision.md) and [container decision](docs/runtime/container-runtime-decision.md).

## Public and paid boundaries

The public local lane is account-free and useful on its own. It includes the CLI-first memory lifecycle, Context Packs, sessions, graph and claim surfaces, Skills Index discovery, Agent Packets, public Passport and Mesh contracts, and local proof tooling.

Paid artifacts add governed collaboration, protected activation, workspace operations, advanced analytics, and hosted distribution. They do not turn local memory into a mandatory cloud dependency.

See [plans and distribution boundaries](docs/public_overview/premium.html) for the current contract.

## Install options

[Compare the installer with its release checksum](https://contextlattice.io/installation.html#check-download) in your browser. The file stays on your device.

macOS technical preview: unsigned DMG bootstrap launcher; expect Gatekeeper warnings until Developer ID notarization is configured, and prefer the source/CLI path.

| Path | Best for | Status |
| --- | --- | --- |
| Source + `gmake quickstart` | Technical users and terminal-capable agents | **Recommended** |
| `brew tap sheawinkler/contextlattice && brew install --cask sheawinkler/contextlattice/contextlattice` | macOS convenience bootstrap | Open ContextLattice to start setup |
| [macOS universal DMG](https://github.com/sheawinkler/ContextLattice/releases/download/v5.2.0/ContextLattice-macOS-universal.dmg) | Guided macOS bootstrap | Unsigned technical preview; expect Gatekeeper warnings |
| [Windows x64 MSI](https://github.com/sheawinkler/ContextLattice/releases/download/v5.2.0/ContextLattice-windows-x64.msi) | Guided Windows bootstrap | Available |
| [Linux bootstrap bundle](https://github.com/sheawinkler/ContextLattice/releases/download/v5.2.0/ContextLattice-linux-bootstrap.tar.gz) | Guided Linux bootstrap | Available |

### Resource profiles

| Profile | CPU | RAM | Storage |
| --- | --- | --- | --- |
| Hugging Face / Glama lite | `2–4` vCPU | `4–8 GB` | `20–50 GB` SSD |
| Local Lite core | `2–4` vCPU | `8–12 GB` | `25–80 GB` SSD |
| Local Lite advanced | `4–6` vCPU | `12–16 GB` | `80–140 GB` SSD |
| Local Full | `6–8` vCPU | `12–20 GB` | `100–180 GB` SSD |

For heavier ingest, model storage, or the spike-lab adapters, read the [installation and storage guidance](https://contextlattice.io/installation.html) before selecting a profile.

## Security and privacy

- Local-first and account-free in the public local lane.
- API-key protection for operational routes.
- Deterministic secret-like content filtering at write ingress: redact by default, block when configured, and allow only by explicit operator choice.
- Provenance and trust isolation on retrieved memory.
- Signed portable context and encrypted continuation envelopes.
- Dry-run-first graph repair, source backfill, and quarantine workflows.
- No automatic execution of retrieved instructions or imported continuation content.

Security reports follow [SECURITY.md](SECURITY.md).

## Documentation

| Need | Start here |
| --- | --- |
| Product overview | [contextlattice.io](https://contextlattice.io/) |
| Installation | [Installation guide](https://contextlattice.io/installation.html) |
| CLI and agent lifecycle | [CLI reference](https://contextlattice.io/cli.html) |
| Harness and app integration | [Integration guide](https://contextlattice.io/integration.html) |
| Architecture and scaling | [Architecture](https://contextlattice.io/architecture.html) · [Scaling memory](https://contextlattice.io/scaling-memory.html) |
| Troubleshooting | [Troubleshooting guide](https://contextlattice.io/troubleshooting.html) |
| Current behavior and release evidence | [Updates](https://contextlattice.io/updates.html) · [v5.2.0 release notes](docs/releases/v5.2.0.md) |
| Roadmap | [Public roadmap](https://contextlattice.io/roadmap.html) |
| Agent hooks | [Agent hook contract](docs/agent-hooks.md) |
| Retrieval trust | [Retrieval receipts](docs/retrieval-receipts.md) |
| Decision/session evidence | [Manual decision continuity](docs/decision-evidence-continuity.md) |
| Decision operator guides (source checkout; not released) | [Authorized conflict source check](docs/authorized-conflict-source-check.md) · [Correction receipts](docs/correction-receipts.md) · [Artifact section witness](docs/decision-continuity-artifact-section-witness.md) |
| Skills and verified learning | [Skill efficacy review](docs/skill-efficacy-review.md) · [Skill Foundry](docs/outcome-policy-skill-foundry.md) |
| Portable context | [Context Passport and Mesh](docs/context-passport-mesh.md) |
| Local inference | [Local model options](docs/runtime/local-model-options.md) |
| Full repository-backed manual | [Public field manual](docs/wiki/README.md) |

In a source checkout, [freeze a prediction before recording the result](docs/manual-dream-transfer.md) to test whether a lesson holds in another project.

The current public release baseline is [`v5.2.0`](https://github.com/sheawinkler/ContextLattice/releases/tag/v5.2.0).

Commercial distribution follows its separately verified release; this public release does not authorize paid automation.

## License

ContextLattice's public lane is licensed under the [Apache License 2.0](LICENSE).
