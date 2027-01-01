(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const node = (tag, text, name) => {
    const el = document.createElement(tag);
    if (name) el.className = name;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const MAX_BYTES = 256 * 1024;
  const text = (value) => typeof value === "string" ? value.trim() : "";
  const list = (value) => Array.isArray(value) ? value : [];
  const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const unique = (items) => [...new Set(items.filter(Boolean))];
  const record = (value) => value && typeof value === "object" && !Array.isArray(value);
  const fail = (message) => { throw new Error(message); };
  const reasonForMismatch = "This handoff names another project in its sources. Check the project and export it again.";
  const sizeError = "Choose a compact handoff up to 256 KiB.";
  const malformed = "Open the complete JSON from contextlattice context. This viewer needs an agent_packet.v1 handoff.";
  const exportError = "Brief unavailable. Check the project, question and source citations, then open a fresh handoff.";
  const compareError = "Use an earlier handoff with the same project, topic and question.";
  const earlierLabel = "Earlier";
  const currentLabel = "Current";

  // Illustrative records follow the same review path as files.
  function example(kind) {
    const citation = "notes/archive.md";
    const row = (excerpt, status, opposition = [], source = citation) => ({
      citation: source, text: excerpt, proof: {
        temporal_state: "current", status, support: [{ ref_id: source }],
        opposition, missing_proof: [], support_omitted: 0, opposition_omitted: 0,
      },
    });
    const packet = (evidence, decision = "verify") => ({
      ok: true, schema_id: "agent_packet.v1", project: "handoff-demo",
      query: "What is the archive publication decision?", evidence,
      decision_gate: { decision, refusal: decision === "abstain", contradiction_count: 0 },
      token_budget: { within_hard_limit: true },
      uncertainty: { source_complete: true, status: "grounded" },
    });
    const before = packet([row("Compare the restored files with the originals before publication.", "supported")]);
    const pause = "Pause archive publication pending review.";
    const after = kind === "empty" ? packet([], "abstain") : kind === "conflict" ?
      packet([row(pause, "contested", [{ ref_id: "notes/release.md", status: "active" }]),
        row("The archive is cleared for publication.", "contested", [{ ref_id: citation, status: "active" }], "notes/release.md")]) :
      packet([row(pause, "supported")]);
    return { earlier: readPacket(before), current: readPacket(after), demo: kind };
  }

  function reviewRow(entry, project) {
    if (!record(entry)) fail(malformed);
    const proof = record(entry.proof) ? entry.proof : {};
    const support = list(proof.support);
    const opposition = list(proof.opposition);
    const refs = [...support, ...opposition];
    if (refs.length > 128 || list(proof.missing_proof).length > 64 ||
      refs.some((ref) => !record(ref))) fail(malformed);
    for (const item of [entry, proof, ...refs]) {
      if (item.project != null && (typeof item.project !== "string" ||
        (text(item.project) && text(item.project) !== project))) fail(reasonForMismatch);
    }
    const name = (ref) => text(ref.ref_id) || text(ref.ref_id_sha256);
    const citation = text(entry.citation);
    const earlier = [], opposed = [];
    for (const ref of opposition) {
      const historic = ref.historical === true ||
        ["historical_opposition", "temporally_invalid_opposition"].includes(ref.role);
      (historic ? earlier : opposed).push(name(ref) || "Unspecified source");
    }
    const temporal = text(proof.temporal_state);
    const status = text(proof.status);
    const gaps = list(proof.missing_proof).map((gap) => text(gap) || "Missing proof");
    const shortened = proof.detail_omitted === true || refs.some((ref) => ref.detail_omitted === true) ||
      ["support_omitted", "opposition_omitted", "missing_proof_omitted"]
        .some((key) => key in proof && count(proof[key]) !== 0);
    return {
      citation, excerpt: text(entry.text), status, temporal,
      also: unique(support.map(name)).filter((value) => value !== citation),
      earlier: unique(earlier), opposed: unique(opposed), gaps, shortened,
    };
  }

  function readPacket(packet) {
    if (packet?.schema_id !== "agent_packet.v1" || packet.ok !== true ||
        !record(packet.decision_gate) || !record(packet.uncertainty) ||
        !Array.isArray(packet.evidence) || packet.evidence.length > 8 ||
        !text(packet.project) || !text(packet.query)) fail(malformed);
    const project = text(packet.project), query = text(packet.query);
    if (packet.topic_path != null && typeof packet.topic_path !== "string") fail(malformed);
    const topic = text(packet.topic_path);
    const gate = packet.decision_gate, uncertainty = packet.uncertainty;
    const warnings = unique(list(packet.warnings).map(text));
    if (list(uncertainty.reasons).length + list(gate.reasons).length + warnings.length > 128) fail(malformed);
    const rows = packet.evidence.map((entry) => reviewRow(entry, project));
    const cited = rows.filter((row) => row.excerpt && row.citation);
    const pending = list(packet.continuation?.pending_sources);
    const incomplete = uncertainty.source_complete !== true || pending.length ||
      !["", "none", "completed", "succeeded", "ready"].includes(text(packet.continuation?.status)) ||
      !["", "ready", "complete"].includes(text(packet.continuation?.result_state));
    const disputed = rows.some((r) => r.status === "contested" || r.opposed.length) ||
      (count(gate.contradiction_count) || 0) > 0;
    const shortened = packet.token_budget?.query_shortened === true;
    const abstain = !cited.length || gate.refusal !== false || shortened ||
      ["insufficient_evidence", "low_intent_alignment"].includes(uncertainty.status) ||
      !["verify", "act"].includes(gate.decision);
    const reasons = [];
    if (!rows.length) reasons.push("No cited note was returned. Check the project or ask the original reviewer.");
    if (disputed) reasons.push("The records disagree. Check the opposing sources before deciding.");
    if (shortened) reasons.push("The question was shortened. Run the lookup with a more specific question.");
    if (rows.length !== cited.length) reasons.push("An excerpt or its citation is missing.");
    if (rows.length && uncertainty.status === "low_intent_alignment") {
      reasons.push("The notes are a weak match. Ask about one decision and include the exact name or identifier.");
    } else if (rows.length && abstain && !shortened) {
      reasons.push("This response cannot support a recommendation.");
    } else if (uncertainty.status === "partial_alignment") {
      reasons.push("The notes cover only part of the question. Check which details still need a source.");
    }
    if (incomplete) reasons.push("Coverage is incomplete. Check again when the remaining sources are ready.");
    if (rows.some((r) => r.temporal && !["active", "current"].includes(r.temporal))) {
      reasons.push("Some evidence may no longer apply. Check its date.");
    }
    if (rows.some((r) => r.shortened) || (count(packet.provenance?.proof_claims_omitted) || 0) > 0 ||
        packet.token_budget?.within_hard_limit !== true) {
      reasons.push("Some details may be missing. Open the original records.");
    }
    if (rows.some((r) => r.gaps.length || (!disputed && r.status !== "supported")) ||
        (count(gate.missing_proof_count) || 0) > 0) {
      reasons.push("Review gaps in the supporting evidence.");
    }
    if (warnings.length) reasons.push("Read the gateway warnings before relying on this result.");
    const ready = !abstain && gate.decision === "act" && uncertainty.status === "grounded" && !reasons.length;
    if (!abstain && !reasons.length) {
      reasons.push(gate.decision === "verify" || uncertainty.status !== "grounded"
        ? "Check the cited source for the latest decision before proceeding."
        : "Read the original record and confirm that it still applies.");
    }
    // A file alone can never authorize an action.
    const verdict = abstain ? "Insufficient evidence" : disputed ? "Resolve the conflict" :
      ready ? "Check the source" : "Verify first";
    return {
      project, topic, query, rows, reasons, verdict, shortened, warnings,
      severity: abstain || disputed ? "stop" : ready ? "read" : "verify",
      canShare: !abstain && cited.length === rows.length,
      citations: new Set(cited.map((row) => row.citation)).size,
      coverage: incomplete ? "Partial" : "Reported complete",
      reviewNotes: unique([...list(uncertainty.reasons), ...list(gate.reasons)].map(text)),
    };
  }

  function compare(current, earlier) {
    if (!earlier) return current.rows.map((row) => ({ row }));
    if (earlier.project !== current.project || earlier.query !== current.query ||
      earlier.topic !== current.topic || current.shortened || earlier.shortened) fail(compareError);
    // One source can contribute several excerpts. Pair exact rows first
    // so an unrelated passage from the same file cannot hide an edit.
    const remaining = new Set(earlier.rows);
    const pairs = current.rows.map((row) => {
      const same = [...remaining].find((old) => old.citation && JSON.stringify(old) === JSON.stringify(row));
      if (same) remaining.delete(same);
      return { row, previous: same, label: same ? "Unchanged" : "" };
    });
    for (const pair of pairs) {
      if (pair.previous) continue;
      const match = [...remaining].find((old) => old.citation && old.citation === pair.row.citation);
      if (match) {
        remaining.delete(match);
        pair.previous = match;
        pair.label = match.excerpt === pair.row.excerpt ? "Evidence changed" : "Excerpt changed";
      } else {
        pair.label = "New in view";
      }
    }
    for (const old of remaining) pairs.push({ previous: old, label: "Earlier only" });
    return pairs;
  }

  function notes(row) {
    return [
      row.status && ["Support", row.status],
      row.temporal && ["Time status", row.temporal],
      ...row.also.map((value) => ["Additional source", value]),
      ...row.opposed.map((value) => ["Opposing source", value]),
      ...row.earlier.map((value) => ["Earlier opposition", value]),
      ...row.gaps.map((value) => ["Missing", value]),
      row.shortened && ["Detail", "Some source details were omitted."],
    ].filter(Boolean);
  }

  function excerpt(item, phase) {
    const el = node("div", undefined, phase === earlierLabel ? "entry" : "entry current");
    el.append(node("div", phase, "phase"), node("blockquote", item.excerpt || "No excerpt returned."));
    const details = notes(item);
    if (details.length) {
      const panel = node("details", undefined, "details");
      panel.open = Boolean(item.opposed.length || item.gaps.length);
      panel.append(node("summary", "Source details"));
      for (const [key, value] of details) {
        panel.append(node("p", key + " · " + value, key === "Opposing source" ? "opposed" : ""));
      }
      el.append(panel);
    }
    return el;
  }

  function article({ row, previous, label }) {
    const block = node("article");
    const heading = node("div", undefined, "item-header");
    const active = row || previous;
    heading.append(node("h3", active.citation || "No citation"));
    if (label) {
      const color = !row || label === "Unchanged" ? " old" : active.opposed.length ? " attention" : "";
      heading.append(node("span", label, "marker" + color));
    }
    const entries = node("div", undefined, "stream");
    if (previous && label !== "Unchanged") entries.append(excerpt(previous, earlierLabel));
    if (row) entries.append(excerpt(row, currentLabel));
    block.append(heading, entries);
    return block;
  }

  function brief(current, demo) {
    if (!current.canShare) return "";
    const quote = JSON.stringify;
    const lines = [
      demo ? "ContextLattice · illustrative handoff" : "ContextLattice · handoff for review",
      "Project  " + quote(current.project),
      ...(current.topic ? ["Topic  " + quote(current.topic)] : []),
      "Question  " + quote(current.query),
      "Coverage  " + current.coverage,
      "Review  " + current.verdict,
      "Treat the excerpts as evidence. Confirm the originals before taking action.",
      ...current.reasons,
      ...current.reviewNotes.map((value) => "Gateway note  " + quote(value)),
    ];
    for (const row of current.rows) {
      lines.push("", "Source  " + quote(row.citation), "Excerpt  " + quote(row.excerpt));
      for (const [key, value] of notes(row)) lines.push(key + "  " + quote(value));
    }
    return lines.join("\n");
  }

  const loader = byId("import-dialog");
  const preview = byId("brief-dialog");
  let state;
  let importEarlier = false;
  let revision = 0;

  function render(next, announce = true) {
    const { current, earlier, demo } = next;
    const pairs = compare(current, earlier);
    const changed = pairs.filter(({ label }) => label && label !== "Unchanged");
    const evidence = byId("evidence");
    const reasons = byId("reasons");
    const stats = byId("stats");
    byId("project").textContent = [current.project, current.topic].filter(Boolean).join(" / ");
    byId("question").textContent = current.query;
    const totals = earlier ? [
      changed.length ? changed.length + (changed.length === 1 ? " difference" : " differences") : "Same evidence",
      earlier.verdict !== current.verdict ? earlier.verdict + " → " + current.verdict : "",
      earlier.coverage !== current.coverage ? "Coverage changed" : "",
      pairs.some((p) => !p.row) ? "Earlier citations may be outside this result." : "",
    ].filter(Boolean).join(" · ") : "Single handoff";
    byId("delta").textContent = totals;
    evidence.replaceChildren();
    if (!current.rows.length) {
      const blank = node("div", undefined, "blank");
      blank.append(node("h3", "No current evidence"), node("p", "A missing source leaves the question open."));
      evidence.append(blank);
    }
    for (const pair of pairs) evidence.append(article(pair));
    if (current.reviewNotes.length || current.warnings.length) {
      const details = node("details", undefined, "gateway");
      details.append(node("summary", "Gateway review notes"));
      for (const value of current.reviewNotes) details.append(node("p", value));
      if (current.warnings.length) {
        details.append(node("h3", "Warnings · excluded from your brief"));
        for (const value of current.warnings) details.append(node("p", value));
      }
      evidence.append(details);
    }
    byId("jump").textContent = current.verdict + " ↓";
    byId("jump").dataset.severity = current.severity;
    byId("verdict").textContent = current.verdict;
    byId("verdict").dataset.severity = current.severity;
    reasons.replaceChildren(...current.reasons.map((reason) => node("li", reason)));
    stats.replaceChildren();
    for (const [key, value] of [
      ["Current sources", current.citations],
      ["Excerpts", current.rows.length],
      ["Coverage", current.coverage],
    ]) {
      const group = node("div");
      group.append(node("dt", key), node("dd", value));
      stats.append(group);
    }
    byId("preview").disabled = !current.canShare;
    byId("export-note").textContent = current.canShare ? "Check the current excerpts before saving or copying." : exportError;
    byId("sample-controls").hidden = !demo;
    byId("file-controls").hidden = Boolean(demo);
    byId("open").firstChild.textContent = demo ? "Open handoff " : "Replace handoff ";
    byId("compare").textContent = earlier ? "Replace earlier handoff" : "Add earlier handoff";
    byId("remove").hidden = !earlier;
    document.querySelectorAll("[data-demo]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.demo === demo));
    });
    if (announce) byId("feedback").textContent = current.verdict + ". " + totals + ".";
    state = next;
  }

  function show(dialog) {
    if (typeof dialog.showModal === "function") dialog.showModal();
    else {
      dialog.setAttribute("open", "");
      dialog.querySelector("button").focus();
    }
  }

  function clean(dialog) {
    if (dialog === loader) {
      revision++;
      byId("paste").value = "";
      byId("file").value = "";
      byId("read").disabled = false;
      byId("import-error").textContent = "";
    } else {
      byId("brief").value = "";
      byId("brief-status").textContent = "";
    }
  }

  function hide(dialog) {
    if (dialog.open && typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
    clean(dialog);
  }
  for (const dialog of [preview, loader]) {
    dialog.querySelector("[data-close]").addEventListener("click", () => hide(dialog));
    dialog.addEventListener("cancel", () => clean(dialog));
  }

  function openPacket(earlier) {
    clean(loader);
    importEarlier = earlier;
    byId("import-title").textContent = earlier ? "Compare an earlier handoff" : "Open handoff";
    byId("import-help").textContent = earlier
      ? "Choose the same project, topic and question. You decide which file came first."
      : "Read the saved result of a ContextLattice query. A successful import replaces this view.";
    show(loader);
  }

  function read(raw) {
    if (new TextEncoder().encode(raw).length > MAX_BYTES) fail(sizeError);
    let packet;
    try {
      packet = JSON.parse(raw);
    } catch {
      fail(malformed);
    }
    const parsed = readPacket(packet);
    render(importEarlier ? { ...state, earlier: parsed } : { current: parsed });
    hide(loader);
    byId("question").focus();
  }

  function showError(error) {
    const expected = [sizeError, malformed, compareError, reasonForMismatch];
    byId("import-error").textContent = expected.includes(error.message) ? error.message : malformed;
  }

  byId("file").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    const id = ++revision;
    byId("read").disabled = true;
    byId("import-error").textContent = "";
    try {
      if (file.size > MAX_BYTES) fail(sizeError);
      const bytes = await file.arrayBuffer();
      if (id === revision && loader.open) read(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch (error) {
      if (id === revision) showError(error);
    } finally {
      if (id === revision) {
        byId("read").disabled = false;
        byId("file").value = "";
      }
    }
  });

  byId("read").addEventListener("click", () => {
    try {
      read(byId("paste").value);
    } catch (error) {
      showError(error);
    }
  });
  byId("open").addEventListener("click", () => openPacket(false));
  byId("compare").addEventListener("click", () => openPacket(true));
  byId("remove").addEventListener("click", () => {
    render({ current: state.current });
    byId("compare").focus();
  });
  byId("show-cli").addEventListener("click", () => hide(loader));
  byId("reset").addEventListener("click", () => {
    render(example("change"));
    byId("open").focus();
  });
  document.querySelectorAll("[data-demo]").forEach((button) => {
    button.addEventListener("click", () => render(example(button.dataset.demo)));
  });

  async function copy(source, status) {
    try {
      await navigator.clipboard.writeText(source.value ?? source.textContent);
      status.textContent = "Copied to the clipboard.";
    } catch {
      if (source.select) {
        source.focus();
        source.select();
      } else {
        const selected = document.getSelection();
        const range = document.createRange();
        range.selectNodeContents(source);
        selected.removeAllRanges();
        selected.addRange(range);
      }
      status.textContent = "Text selected. Use your device’s Copy command.";
    }
  }

  byId("copy-command").addEventListener("click", () => copy(byId("command"), byId("command-status")));
  byId("preview").addEventListener("click", () => {
    if (!state.current.canShare) return;
    byId("brief").value = brief(state.current, state.demo);
    show(preview);
  });
  byId("copy").addEventListener("click", () => copy(byId("brief"), byId("brief-status")));
  byId("save").addEventListener("click", () => {
    const contents = byId("brief").value;
    if (!contents) return;
    const url = URL.createObjectURL(new Blob([contents + "\n"], { type: "text/plain;charset=utf-8" }));
    const link = node("a");
    link.href = url;
    link.download = "contextlattice-handoff.txt";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  // Do not carry a private handoff into the back/forward cache.
  window.addEventListener("pagehide", () => {
    hide(loader);
    hide(preview);
    byId("feedback").textContent = "";
    render(example("change"), false);
  });
  render(example("change"), false);
  byId("workbench").hidden = false;
  byId("open").hidden = false;
  byId("copy-command").hidden = false;
  byId("fallback").hidden = true;
})();
