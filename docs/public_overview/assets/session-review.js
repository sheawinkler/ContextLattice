// A saved session is a historical record. The file digest checks for edits.
// It does not authenticate the person who created it or query a live gateway.
(() => {
  "use strict";

  const errors = {
    invalid: "Choose a complete Continuity Zero JSON export from the CLI.",
    digest: "The saved contents differ from the recorded fingerprint. Export the session again.",
    local: "This browser cannot check the file here. Use HTTPS or open the offline edition in a desktop browser.",
    grant: "Review this access grant with the CLI so it can check the current permissions.",
    pair: "Choose the same project, repository, branch, session, agent and harness. Use complete Git revisions for both exports.",
    order: "Open the newer export first. The earlier export must predate it and cannot have a later checkpoint.",
    conflict: "These checkpoints disagree about an event or its time. Review the session in the CLI.",
    held: "Compare two exports that both contain a selected session, checkpoint and specific next step.",
  };
  const reject = (code = "invalid") => { throw new Error(errors[code]); };
  const digest = (s) => typeof s === "string" && /^sha256:[0-9a-f]{64}$/.test(s);
  const clean = (s, n) => typeof s === "string" && s.length <= n && s.trim() &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(s);
  const token = (s) => clean(s, 160) && !/\s/.test(s);
  const tags = (items) => Array.isArray(items) && items.length <= 128 && items.every(token);
  const unique = (items) => [...new Set(items)];
  const revision = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  const fallback = "Verify current local state and execute the smallest evidence-backed next action.";

  // Match Go's json.Marshal for the v1 manifest's ASCII keys, bounded numbers
  // and HTML-escaped strings. Leave the attached format envelope out of the
  // digest exactly as the gateway does in frontierT9FinalizeResponse.
  function canonical(v, level = 0) {
    if (level > 14) reject();
    if (Array.isArray(v)) return "[" + v.map((x) => canonical(x, level + 1)).join(",") + "]";
    if (v && typeof v === "object") {
      const keys = Object.keys(v).sort();
      if (keys.some((k) => !/^[a-zA-Z0-9_.-]{1,128}$/.test(k))) reject();
      return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(v[k], level + 1)).join(",") + "}";
    }
    if (typeof v === "number" && (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER)) reject();
    return JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) =>
      "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  }

  async function fingerprint(value) {
    if (!globalThis.crypto?.subtle) reject("local");
    const bytes = new TextEncoder().encode(canonical(value));
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return "sha256:" + Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
  }

  // Preserve sub-millisecond order. Fresh checkpoints can share the same
  // millisecond and the CLI writes variable-length fractional seconds.
  function stamp(value) {
    const parts = typeof value === "string" &&
      /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(value);
    if (!parts || !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 19) !== parts[1]) reject();
    return parts[1] + "." + (parts[2] || "").padEnd(9, "0");
  }

  const guidance = new Map([
    ["multiple_active_objectives", "Several objectives are active. Select one with --session-id."],
    ["commit_evidence_absent", "There is no recorded revision. Verify the decision, save the next step and export again."],
    ["commit_mismatch", "The Git revision changed. Review the new commit before recording another step."],
    ["branch_mismatch", "The checked-out branch differs from the session branch."],
    ["repository_mismatch", "Check the repository owner and remote before resuming."],
    ["agent_id_mismatch", "Select the agent that owns the session."],
    ["session_not_found_in_scope", "Check the project and the selected session."],
    ["no_active_session", "Start or select the session for this project."],
    ["stale_session", "Verify that this session is still active."],
    ["context_passport_absent", "No Context Passport was attached."],
    ["context_preparation_absent", "No prepared context was attached."],
  ]);
  const explain = (risk) => guidance.get(risk) || risk.replaceAll("_", " ");

  async function inspect(input) {
    const { manifest_id, manifest_digest, format_contract: contract, ...material } = input;
    const { schema_id, version, decision, ok, repository: repo, generated_at, project,
      safety, session, checkpoint, agent_id, harness, continuity, reasons } = material;
    const valid = contract?.validation;
    if (schema_id !== "continuity_zero.v1" || version !== 1 || contract?.schema_id !== schema_id ||
        contract.contract_valid !== true || contract.truncated !== false || valid?.status !== "passed" ||
        !Array.isArray(valid.errors) || valid.errors.length || !digest(manifest_digest) ||
        !["ready", "rejected", "abstain"].includes(decision) || ok !== (decision === "ready") ||
        !token(project) || !tags(reasons) || !tags(continuity?.risks) ||
        safety?.advisory_only !== true || safety.automatic_model_execution !== false ||
        safety.runner_dispatch !== false || safety.filesystem_mutation !== false ||
        safety.local_path_returned !== false || safety.transport_performed !== false ||
        repo?.local_path_transmitted !== false || !Array.isArray(repo.repository_digests) ||
        !repo.repository_digests.length || repo.repository_digests.length > 128 ||
        !repo.repository_digests.every(digest)) reject();
    if (manifest_id !== "czero_" + manifest_digest.slice(7, 31) ||
        await fingerprint(material) !== manifest_digest) reject("digest");
    if (material.context_grant?.state !== "not_requested") reject("grant");

    const exported = stamp(generated_at);
    const risks = unique([...reasons, ...continuity.risks]);
    const base = { project, decision, risks, generated_at, exported, digest: manifest_digest };
    const hold = (title, message) => ({
      ...base, held: true, title, message,
      guidance: unique(risks.map((code) => guidance.get(code)).filter(Boolean)),
    });
    if (decision === "rejected") return hold("Handoff rejected", "The CLI rejected this session. Check its scope before continuing.");
    if (decision === "abstain") return hold("No session selected", "The CLI could not choose one active objective.");
    const { objective, next_move, current_state, delta } = continuity;
    if (session?.state !== "selected" || session.status !== "active" || !token(session.session_id) ||
        !digest(session.packet_digest) || !digest(session.rollup_digest) || !token(agent_id) ||
        !token(harness) || !token(repo.branch) || typeof repo.commit !== "string" ||
        !/^[0-9a-f]{7,64}$/.test(repo.commit) || !Array.isArray(delta) || delta.length > 5 ||
        !["absent", "present"].includes(checkpoint?.state)) reject();
    if (checkpoint.state !== "present") return hold("No checkpoint", "Save a decision and its next step in this session, then export again.");
    if (!clean(objective, 1200) || !clean(next_move, 720) || next_move.trim() === fallback) {
      return hold("Step missing", "Record a goal and a specific next action before continuing.");
    }
    if (!token(checkpoint.event_id) || !digest(checkpoint.event_digest) || !token(checkpoint.event_type) ||
        (current_state !== "" && !clean(current_state, 160))) reject();
    const time = stamp(checkpoint.created_at);
    const events = new Map();
    let previous = exported;
    for (const event of delta) {
      if (!token(event?.event_id) || !token(event.event_type) || events.has(event.event_id) ||
          (event.summary !== "" && !clean(event.summary, 4000))) reject();
      const when = stamp(event.created_at);
      if (when > previous) reject("conflict");
      previous = when;
      events.set(event.event_id, event);
    }
    const match = events.get(checkpoint.event_id);
    if (time > exported || (match && (stamp(match.created_at) !== time ||
        match.event_type !== checkpoint.event_type))) reject("conflict");
    const repositories = unique(repo.repository_digests).sort();
    const scope = [project, agent_id, harness, session.session_id, repo.branch, ...repositories];
    return { ...base, time, objective, next_move, state: current_state, events, checkpoint,
      agent_id, harness, session: session.session_id, branch: repo.branch, commit: repo.commit,
      repositories, scope, redacted: material.measurement?.redaction?.applied === true };
  }

  function compare(now, before) {
    if (!now || !before || now.held || before.held) reject("held");
    if (JSON.stringify(now.scope) !== JSON.stringify(before.scope) ||
        !revision.test(now.commit) || !revision.test(before.commit)) reject("pair");
    if (before.exported >= now.exported || before.time > now.time) reject("order");
    const a = before.checkpoint, b = now.checkpoint;
    const same = a.event_id === b.event_id;
    if (same !== (before.time === now.time) || same !== (a.event_digest === b.event_digest) ||
        (same && a.event_type !== b.event_type)) reject("conflict");
    for (const [id, event] of before.events) {
      const later = now.events.get(id);
      if (later && (later.summary !== event.summary || later.event_type !== event.event_type ||
          stamp(later.created_at) !== stamp(event.created_at))) reject("conflict");
    }
    const changed = [];
    if (before.objective !== now.objective) changed.push("Goal");
    if (before.next_move !== now.next_move) changed.push("Next step");
    if (!same) changed.push("Checkpoint");
    if (before.commit !== now.commit) changed.push("Revision");
    if (before.state !== now.state) changed.push("State");
    if (JSON.stringify([...before.risks].sort()) !== JSON.stringify([...now.risks].sort())) changed.push("Risks");
    return changed;
  }

  async function check(view, repository, branch, commit) {
    const identity = repository.trim().toLowerCase().replace(/\.git$/, "");
    if (!/^[a-z0-9._-]+\/[a-z0-9._-]+$/.test(identity) ||
        identity.split("/").some((v) => v === "." || v === "..") || identity.length > 512) {
      return "Enter owner/repository without a URL, credentials or a local path.";
    }
    if (!branch.trim() || !revision.test(commit.trim().toLowerCase())) {
      return "Enter the branch and the full 40 or 64 character Git commit.";
    }
    const hash = await fingerprint({ repository_id: identity });
    if (!view.repositories.includes(hash)) return "Repository name differs or the file only names a local directory.";
    if (view.branch !== branch.trim()) return "Branch differs from the saved branch.";
    if (view.commit !== commit.trim().toLowerCase()) return "Revision differs. Review the changes and export a new handoff.";
    return "The entered repository, branch and revision match the file. Check local edits and confirm the session separately.";
  }

  globalThis.ContextLatticeSessionReview = Object.freeze({
    inspect, compare, check, explain,
    advice: (error) => Object.values(errors).includes(error?.message) ? error.message : "",
  });
})();
