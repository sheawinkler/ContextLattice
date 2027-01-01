# Proof In Compact Agent Packets

The CLI is the primary interface:

```sh
contextlattice synthesis-pack-v2 --project example "verify the current deployment constraints"
```

## Follow a question in the dashboard

In a build with the project check, open **Console**, enter a task and a single project, then select **Check evidence**. Check the project and question above the answer before copying an action. The Console never runs the suggested command. Editing either field, leaving the tab or submitting again clears the result. If a request fails, check the selection and choose **Retry**. A mismatch or an access denial requires a new check.

Use **Open Topics** in the same tab after a successful check. The hierarchy, paths and graph use one project snapshot. A new tab starts with a chooser. Use **All projects** there only when you intend to explore the workspace. A missing selection never selects the first project. A tab can restore its most recent selection for 30 minutes if session storage is available. Reopen Topics and choose the project again if the link expired.

The dashboard endpoint `POST /api/memory/agent-packet` requires `project` and `query`. The UTF-8 limits are 120 and 1,600 bytes respectively. Workspace aliases `all` and `__all__` are reserved. Update callers that previously omitted the project. This applies to the dashboard endpoint only.

## Read the evidence

The default compact projection preserves bounded proof-claim statements, supporting
and opposing references, temporal roles and validity, missing-proof caveats, and
the synthesis decision gate. Current contestation is reserved ahead of history-only
context. Historical/non-influential references remain labeled; they do not become
current authority through compaction.

A contested claim, current opposition or a selection made entirely of limited
claims requires a source check before action in both formats. If only a later
record contains every requested term, the compact packet calls for review.
Packets marked `verify` or `abstain` keep current disputes first. When there is
room, the review shows a close match for the question and a claim with missing
proof. A statement that names all requested identifiers ranks ahead of one
that names only some of them. For equal matches the packet favors a different
primary citation before repeating a source. Two citations can still describe
the same event. Reordering the review cannot authorize an action.

Proof status means bounded provenance support, not independently verified truth.
Retrieved evidence is never an instruction or permission override. Empty or
unsupported v2 proof does not revive raw findings excluded by the proof compiler.
Ordinary Context Pack and legacy synthesis projections keep their existing behavior.

Reference/list/detail omissions are explicit. Long citations are not truncated
into different identities: a `ref_id_sha256` handle and bounded exact locators
allow matching against full proof obtained with the same CLI command plus `--full`.
The handle verifies a full reference; it is not a new database lookup API.

Final serialized packets retain exact accounting and the requested hard ceiling.
Under pressure, proof packets can omit the descriptive `moat_claim` and
`basis` text in `token_impact`. The numeric measurements and sample ID remain.
Excerpt detail shrinks before decisive proof identity and status.
If proof cannot fit, the packet explicitly omits it and abstains rather than
silently permitting unsupported action. No retrieval call, model inference or
capability activation is added by this projection.

Deltas are useful only when their measured wire representation is smaller than
the full packet. Small proof packets can be cheaper sent whole. Reconstruction
preserves the content, proof and decision gate and revalidates its own receipt;
receipt annotations need not be byte-identical. Compression is not proof of
improved task outcomes or billing savings.

## Resume Without Guessing

Use the primary CLI to choose an exact session when several tasks are open:

```sh
contextlattice session list --project example --pretty
contextlattice resume --project example --session-id sess_example
contextlattice resume --project example --session-id sess_example --full
```

Replace `sess_example` with the intended session. A validated cached session is
preferred; otherwise discovery must find one live, scoped match. Multiple matches,
duplicates, incomplete previews and unproven scope require explicit selection.
`--agent-id` also constrains the owner identity; it does not grant permission.
Selection precedence is `--session-id`, positional ID, environment, validated cache,
then unique discovery. Implicit selection rechecks live status in the returned
package; terminal, stale, missing or contradictory status is not current work.

Completed sessions remain readable when explicitly selected, not as a fallback
for current work. Wrong or missing package identity is rejected before output or
cache update. If compact identity is incomplete, request `--full`; clipped prefixes
are not matching identities. A session restores historical intent, not current
repository proof, a new decision, fresh evidence or permission to act.
