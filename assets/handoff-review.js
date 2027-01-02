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
  const malformed = "Open the complete JSON from contextlattice context, notes ask or continuity-zero.";
  const exportError = "Brief unavailable. Check the project, question and source citations, then open a fresh handoff.";
  const compareError = "Use an earlier handoff with the same project, topic and question.";
  const earlierLabel = "Earlier";
  const currentLabel = "Current";

  // Read the example once, before any user can replace the visible review.
  // The static version and subsequent comparisons use the same evidence.
  const illustration = {
    project: byId("project").textContent,
    query: byId("question").textContent,
    citation: byId("evidence").querySelector("h3").textContent,
    earlier: byId("evidence").querySelector("blockquote").textContent,
    current: byId("evidence").querySelector(".current blockquote").textContent,
  };

  function example(kind) {
    const citation = illustration.citation;
    const row = (excerpt, status, opposition = [], source = citation) => ({
      citation: source, text: excerpt, proof: {
        temporal_state: "current", status, support: [{ ref_id: source }],
        opposition, missing_proof: [], support_omitted: 0, opposition_omitted: 0,
      },
    });
    const packet = (evidence, decision = "verify") => ({
      ok: true, schema_id: "agent_packet.v1", project: illustration.project,
      query: illustration.query, evidence,
      decision_gate: { decision, refusal: decision === "abstain", contradiction_count: 0 },
      token_budget: { within_hard_limit: true },
      uncertainty: { source_complete: true, status: "grounded" },
    });
    const before = packet([row(illustration.earlier, "supported")]);
    const pause = illustration.current;
    const after = kind === "empty" ? packet([], "abstain") : kind === "conflict" ?
      packet([row(pause, "contested", [{ ref_id: "notes/release.md", status: "active" }]),
        row("The archive is cleared for publication.", "contested", [{ ref_id: citation, status: "active" }], "notes/release.md")]) :
      packet([row(pause, "supported")]);
    if (kind === "detail") {
      const topic_path = "archive/review";
      const sample = (n, body) => readDecision({
        schema_id: "cli_scoped_recall.v1",
        context: { ...after, topic_path, agent_id: "reviewer", session_id: "example",
          continuation: { status: "succeeded", result_state: "ready", pending_sources: [], token: "" } },
        named_decision: { project: after.project, topic_path, decision_id: "publication", scope: "public",
          agent_id: "reviewer", session_id: "example", source: "temporal_decision_context.v1",
          as_of: "2026-10-0" + n + "T09:00:00Z", status: "needs_source_check",
          current_version: 1, receipt_version: n, ...body },
      });
      const details = [{ version: 2, value: "Keep testing the restore in private. Leave the public download closed." }];
      return { demo: kind, earlier: sample(1, { recorded_value: pause }),
        current: sample(2, { qualified_guidance: { value: pause, details } }) };
    }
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

  const wrongNote = "Use the complete JSON from contextlattice notes ask. A plan lists files and has no excerpts.";
  const wrongPair = "Choose two notes reviews with the same project, question and selected paths.";
  const fingerprint = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
  const bounded = (s, max) => text(s) && s === s.trim() && new TextEncoder().encode(s).length <= max &&
    !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(s);
  const between = (n, low, high) => count(n) !== null && n >= low && n <= high;

  // Notes are direct quotes from selected files. A saved review carries
  // neither a gateway decision nor a trustworthy claim of verification.
  // JSON.parse keeps only the last occurrence. Check names after parsing
  // valid JSON so a repeated field cannot silently change the review.
  function uniqueReviewFields(raw) {
    const objects = [];
    for (const token of raw.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|[{}]/g)) {
      if (token[0] === "{") objects.push(new Set());
      else if (token[0] === "}") objects.pop();
      else if (token[2]) {
        const fields = objects.at(-1), key = JSON.parse(token[1]);
        if (fields.has(key)) return false;
        fields.add(key);
      }
    }
    return true;
  }

  // A saved decision is an observation. Keep it separate from the
  // evidence list, never add its words to a transferable brief.
  const wrongDecision = "Use the original scoped handoff, including its decision and context.";
  const wrongHistory = "Use an earlier record of the same decision, scope and actor.";
  const held = {
    pending: "Pending", expired: "Expired", retracted: "Retracted", unresolved_contradiction: "Conflicting decisions",
    warming_or_unavailable: "Incomplete search", unavailable: "Unavailable",
  };

  function readDecision(file) {
    const p = file.context, d = file.named_decision;
    const view = readPacket(p);
    const resume = p.surface === "session_resume";
    const check = (ok) => { if (!ok) fail(wrongDecision); };
    const address = (v) => bounded(v, 240) && /^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/.test(v);
    check(Object.keys(file).length === 3 && record(d) && d.source === "temporal_decision_context.v1" &&
      d.project === p.project && d.project === view.project && bounded(d.project, 128) &&
      (d.topic_path === p.topic_path || resume && p.topic_path === "") && address(d.topic_path) &&
      (d.scope === "" || address(d.scope) && d.scope.length <= 120) &&
      bounded(d.decision_id, 128) && /^[\w.:-]+$/.test(d.decision_id));
    if (resume) {
      const session = p.session;
      check(record(session) && session.id === p.session_id && session.agent_id === p.agent_id &&
        session.project === p.project && [session, p.session_rollup].every((r) => !r?.topic_path || r.topic_path === d.topic_path));
      view.topic = d.topic_path;
    }
    const { status, current_version: active, receipt_version: latest, as_of: at } = d;
    const named = status === "needs_source_check";
    check(named || typeof status === "string" && Object.hasOwn(held, status));
    let fields = 6, time = "";
    if (status !== "unavailable") {
      check(between(latest, 1, 32) && bounded(at, 32) &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(at) &&
        Number.isFinite(Date.parse(at)) && new Date(at).toISOString().startsWith(at.slice(0, 19)));
      time = at.slice(0, 19) + at.slice(19, -1).slice(1).padEnd(9, "0");
      fields += 2;
      if ("agent_id" in d || "session_id" in d) {
        check(bounded(d.agent_id, 120) && d.agent_id === p.agent_id &&
          bounded(d.session_id, 160) && d.session_id === p.session_id);
        fields += 2;
      }
    }
    if (named || status === "warming_or_unavailable") {
      check(between(active, 1, latest));
      fields++;
    }
    const quotes = [];
    let bytes = 0, last = 0;
    function quote(value, v) {
      check(bounded(value, 600) && !/[\t\n\ud800-\udfff]/u.test(value));
      bytes += new TextEncoder().encode(value).length;
      check(bytes <= 600);
      quotes.push({ v, value });
    }
    if (named && "recorded_value" in d) {
      quote(d.recorded_value, active);
      fields++;
    } else if (named && "qualified_guidance" in d) {
      const q = d.qualified_guidance;
      check(record(q) && Object.keys(q).length === 2 && list(q.details).length);
      quote(q.value, active);
      for (const part of q.details) {
        check(record(part) && Object.keys(part).length === 2 && part.version !== active &&
          between(part.version, last + 1, latest));
        last = part.version;
        quote(part.value, last);
      }
      fields++;
    }
    check(Object.keys(d).length === fields);
    const c = p.continuation;
    const ready = c && c.token === "" && Array.isArray(c.pending_sources) && !c.pending_sources.length &&
      (c.status === "succeeded" ? c.result_state === "ready" :
        ["none", "complete", "completed", "ready"].includes(c.status) &&
        ["", "ready", "complete", "completed", "final"].includes(c.result_state));
    if (!ready || p.decision_gate.refusal !== false || !["act", "verify"].includes(p.decision_gate.decision) ||
        (p.decision_gate.contradiction_count ?? (resume ? 0 : null)) !== 0 ||
        view.shortened || !resume && view.severity === "stop" ||
        view.rows.some((r) => r.status === "contested" || r.opposed.length)) quotes.length = 0;
    const label = named ? quotes.length ? "Recorded" : "Text withheld" : held[status];
    view.decision = { d, time, quotes, label };
    view.canShare = false;
    view.reasons.unshift("Check the latest decision with its owner. This file is a snapshot.");
    if (!quotes.length) {
      view.verdict = label;
      view.severity = "stop";
    }
    return view;
  }

  function decisionChange(next, before) {
    if (!next && !before) return "";
    if (!next || !before || !before.time || before.time > next.time ||
        before.d.receipt_version > next.d.receipt_version ||
        ["scope", "agent_id", "decision_id"].some((k) => next.d[k] !== before.d[k])) fail(wrongHistory);
    for (const q of next.quotes) {
      if (before.quotes.some((old) => old.v === q.v && old.value !== q.value)) fail(wrongHistory);
    }
    if (next.label !== before.label) return before.label + " → " + next.label;
    if (next.d.current_version !== before.d.current_version) return "Applicable version changed";
    if (JSON.stringify(next.quotes) !== JSON.stringify(before.quotes)) return "Details changed";
    return next.d.receipt_version === before.d.receipt_version ? "Same decision record" : "History advanced";
  }

  function decisionArticle(now, earlier) {
    const el = node("article"), head = node("div", "", "item-header"), d = now.d;
    el.id = "decision";
    head.append(node("h3", d.decision_id + " · " + (d.scope || "Default scope")),
      node("span", now.label, "marker attention"));
    const stream = node("div", "", "stream");
    el.append(head, node("p", d.agent_id ? "Agent · " + d.agent_id : "No actor recorded"), stream);
    for (const row of [now, earlier].filter(Boolean)) {
      const old = row !== now, r = row.d;
      const entry = node("div", "", old ? "entry" : "entry current");
      entry.append(node("div", (old ? "Earlier" : "At export") +
        (r.receipt_version ? " · History v" + r.receipt_version : ""), "phase"));
      if (r.as_of) entry.append(node("p", moment(r.as_of)));
      if (row.quotes.length && now.quotes.length) {
        row.quotes.forEach((q, i) => {
          const added = i && !old && earlier && q.v > earlier.d.receipt_version;
          entry.append(node("p", (added ? "Added detail" : i ? "Detail" : "Decision") + " v" + q.v,
            added ? "addition" : ""), node("blockquote", q.value));
        });
      } else if (old) entry.append(node("p", row.label + " · Earlier text withheld"));
      stream.append(entry);
    }
    return el;
  }

  function readNoteReview(p, direct = false) {
    if (p.mode !== "ask" || !bounded(p.project, 80) || !bounded(p.query, 512) ||
        !/^[\p{L}\p{Nd}][\p{L}\p{Nd}_.-]*$/u.test(p.project) || /[\t\n]/.test(p.query) ||
        !fingerprint(p.selection_sha256) || !fingerprint(p.snapshot_sha256) ||
        !bounded(p.observed_at, 32) || !Number.isFinite(Date.parse(p.observed_at)) ||
        !between(p.source_count, 1, 32) || !between(p.bytes_read, 0, 2097152) ||
        !between(p.passages, 0, 8192) || !between(p.omitted_passages, 0, 8192 - p.passages) ||
        !between(p.query_terms, 1, 512) || !between(p.matched_passages, 0, p.passages) ||
        !Array.isArray(p.evidence) || p.evidence.length > Math.min(p.matched_passages, 8) ||
        p.omitted_matches !== p.matched_passages - p.evidence.length ||
        p.result !== (p.evidence.length ? "review" : p.matched_passages ? "budget_too_small" : "no_match")) {
      fail(wrongNote);
    }
    const edited = typeof p.typed_file === "string" && /\.md$/i.test(p.typed_file);
    const revisions = new Map(), locations = new Set();
    const rows = p.evidence.map((e) => {
      if (!record(e) || !bounded(e.file, 220) || !/\.md$/i.test(e.file) || /[:\\\n\t]/.test(e.file) ||
          e.file.split("/").some((name) => !name || name.startsWith(".") || name !== name.trim()) ||
          !fingerprint(e.sha256) || (revisions.has(e.file) && revisions.get(e.file) !== e.sha256) ||
          !between(e.line_start, 1, 262144) || !between(e.line_end, e.line_start, 262144) ||
          !between(e.matched_terms, 1, p.query_terms) || !bounded(e.text, 2048) ||
          e.text.split("\n").length !== e.line_end - e.line_start + 1 ||
          (e.heading !== undefined && (!bounded(e.heading, 180) || e.heading.includes("\n")))) fail(wrongNote);
      const citation = e.file + ":" + e.line_start + (e.line_end > e.line_start ? "-" + e.line_end : "");
      if (e.citation !== citation || locations.has(citation)) fail(wrongNote);
      revisions.set(e.file, e.sha256);
      locations.add(citation);
      return {
        file: e.file, digest: e.sha256, from: e.line_start, to: e.line_end, citation, excerpt: e.text,
        heading: e.heading, matched: e.matched_terms, terms: p.query_terms, savedQuote: !direct, opposed: [], gaps: [],
      };
    });
    if (revisions.size > p.source_count) fail(wrongNote);
    // Compare only displayed quotes. Never trust a saved file to say which
    // passages repeat or whether their sources are independent.
    for (const row of rows) {
      const first = rows.find((other) => row.heading === other.heading && row.excerpt === other.excerpt);
      if (first !== row) row.repeatOf = first.citation;
    }
    const reasons = [];
    if (p.result === "no_match") reasons.push("Try an exact identifier or the words used in the notes.");
    if (p.result === "budget_too_small") reasons.push("Increase --max-bytes or select fewer files. No complete excerpt fit.");
    if (rows.length) reasons.push("These are matching passages. Check the originals for more context and any corrections.");
    if (rows.some((row) => row.repeatOf)) {
      reasons.push("Some citations have repeated text. Check whether they come from the same original.");
    }
    if (p.omitted_matches) reasons.push(p.omitted_matches === 1 ? "One more match is outside this view." :
      p.omitted_matches + " more matches are outside this view.");
    if (p.omitted_passages) reasons.push("The reader skipped " + p.omitted_passages +
      (p.omitted_passages === 1 ? " block." : " blocks.") + (direct ? " See the notes receipt for details." : " Use notes plan to see why."));
    return {
      review: direct ? undefined : p,
      selection: p.selection_sha256, snapshot: p.snapshot_sha256, project: p.project, query: p.query, sample: p.sample === true,
      sources: p.source_count, rows, citations: revisions.size, reasons, warnings: [],
      verdict: rows.length ? "Check the originals" : p.matched_passages ? "No excerpt fit" : "No matching passage",
      canShare: Boolean(rows.length), severity: rows.length ? "verify" : "stop",
      coverage: p.source_count + (p.source_count === 1 ? " file selected" : " files selected"),
      reviewNotes: [
        ...(p.sample === true ? ["Sample notes · illustrative only"] : []),
        ...(direct ? [edited ? "Selected sources read in this tab" : "Selected files read in this tab"] : []),
        ...(edited ? [direct ? "Includes text entered in this tab" :
          "Review labels one source as text entered in a browser"] : []),
        "Observed · " + p.observed_at, "Bytes read · " + p.bytes_read, "Passages searched · " + p.passages,
        "Selection SHA-256 · " + p.selection_sha256, "Snapshot SHA-256 · " + p.snapshot_sha256,
      ],
    };
  }

  function compareNotes(current, earlier) {
    if (current.selection !== earlier.selection || current.project !== earlier.project ||
        current.query !== earlier.query || current.sources !== earlier.sources) fail(wrongPair);
    for (const now of current.rows) {
      for (const old of earlier.rows) {
        if (now.file !== old.file) continue;
        if ((current.snapshot === earlier.snapshot && now.digest !== old.digest) ||
            (now.digest === old.digest && now.citation === old.citation && now.excerpt !== old.excerpt)) fail(wrongNote);
      }
    }
    const remaining = new Set(earlier.rows);
    const pairs = current.rows.map((row) => ({ row }));
    // Match intact quotes before considering a line number. Adding a
    // paragraph at the top of a file can move every citation below it.
    const attach = (pair, previous) => {
      remaining.delete(previous);
      const { row } = pair;
      pair.previous = previous;
      pair.label = row.excerpt !== previous.excerpt ? "Excerpt changed" :
        row.heading !== previous.heading ? "Heading changed" :
        row.citation !== previous.citation ? "Lines moved" :
        row.digest !== previous.digest ? "File changed" : "Unchanged";
    };
    for (const same of [
      (a, b) => a.excerpt === b.excerpt && a.heading === b.heading && a.citation === b.citation,
      (a, b) => a.excerpt === b.excerpt && a.heading === b.heading,
      (a, b) => a.excerpt === b.excerpt,
      (a, b) => a.citation === b.citation,
    ]) {
      for (const pair of pairs) {
        if (pair.previous) continue;
        const old = [...remaining].find((r) => r.file === pair.row.file && same(r, pair.row));
        if (old) attach(pair, old);
      }
    }
    for (const pair of pairs) {
      if (pair.previous) continue;
      const fromFile = (r) => r.file === pair.row.file;
      const old = [...remaining].filter(fromFile);
      if (old.length === 1 && pairs.filter((p) => !p.previous && fromFile(p.row)).length === 1) attach(pair, old[0]);
      else pair.label = "New in view";
    }
    for (const old of remaining) pairs.push({ previous: old, label: "Earlier only" });
    return pairs;
  }

  function compare(current, earlier) {
    if (!earlier) return current.rows.map((row) => ({ row }));
    if (current.selection || earlier.selection) return compareNotes(current, earlier);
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

  const includedCheck = "Matched as part of the selection.";
  const checkMessages = {
    unchecked: "Original not checked.",
    written: "Entered in this tab. Compare a saved copy to check the file.",
    checking: "Checking the selected file…",
    matched: "File digest and cited lines match. Confirm the context in the original.",
    modified: "Different file revision. Check the selection or run notes ask again.",
    changed: "The file digest matches, but the quoted lines differ. Request a fresh review.",
    unreadable: "Could not check the file. Choose the original UTF-8 Markdown file up to 256 KiB.",
  };
  const setBlocked = (current) => current.setCheck && !["unchecked", "matched"].includes(current.setCheck);
  const canPreview = (current) => current.canShare && !setBlocked(current) &&
    !current.rows.some((row) => row.check && !["matched", "written", "unchecked"].includes(row.check));

  function reviewSummary(current) {
    if (setBlocked(current)) {
      const pending = current.setCheck === "checking";
      const label = current.setCheck === "revision" ? "Files changed" :
        current.setCheck === "different" ? "Review differs" : pending ? "Checking files" : "Recheck files";
      return { verdict: label, severity: pending ? "verify" : "stop", reasons: current.reasons };
    }
    if (current.setCheck === "matched" && current.rows.length) {
      if (!canPreview(current)) return { verdict: "Recheck a quote", severity: "stop", reasons: current.reasons };
      return {
        verdict: "Files match", severity: "matched",
        reasons: ["Read the surrounding text for context. Matching copies cannot confirm which instruction applies.",
          ...current.reasons.slice(1)],
      };
    }
    return current;
  }

  function updatePreview(current) {
    const { verdict, severity, reasons } = reviewSummary(current);
    byId("jump").textContent = verdict + " ↓";
    byId("jump").dataset.severity = severity;
    byId("verdict").textContent = verdict;
    byId("verdict").dataset.severity = severity;
    byId("reasons").replaceChildren(...reasons.map((reason) => node("li", reason)));
    byId("review").classList.toggle("recheck-needed", Boolean(setBlocked(current)));
    if (current.review) {
      const unchecked = "#evidence .current .original[data-outcome=unchecked] .check-result";
      for (const result of document.querySelectorAll(unchecked)) {
        result.textContent = current.setCheck === "matched" ? includedCheck : checkMessages.unchecked;
      }
    }
    const allowed = canPreview(current);
    byId("preview").disabled = !allowed;
    const pilot = byId("team-next");
    if (pilot) pilot.hidden = !allowed || !current.selection || current.sample;
    const plans = byId("session-next");
    if (plans) plans.hidden = !current.saved || current.saved.held;
    byId("export-note").textContent = allowed ? "Check the current excerpts before saving or copying." :
      !current.canShare ? exportError : setBlocked(current) ?
        "Recheck the whole selection or clear that check before exporting." :
        "Check the original file again or clear the check before exporting.";
  }

  async function checkOriginal(file, row) {
    if (file.size > MAX_BYTES || !/\.md$/i.test(file.name)) return "unreadable";
    const bytes = await file.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
    if (hex !== row.digest) return "modified";
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const cited = raw.replaceAll("\r\n", "\n").split("\n").slice(row.from - 1, row.to);
    return cited.length === row.to - row.from + 1 && cited.join("\n").trim() === row.excerpt ? "matched" : "changed";
  }

  // Only a file chosen in this tab can update the check. Replacing an
  // excerpt or clearing a pending check discards any late result.
  function originalControl(row) {
    const group = node("details", undefined, "original");
    const title = node("summary", "Check original file");
    const label = node("label", "Select the original " + row.file + " to check this quote on your device.");
    const input = node("input");
    input.type = "file";
    input.accept = ".md,text/markdown";
    const result = node("p", undefined, "check-result");
    result.setAttribute("role", "status");
    const clear = node("button", "Clear check");
    clear.type = "button";
    label.append(input);
    group.append(title, label, result, clear);
    let pending = 0;
    const report = (value) => {
      row.check = value;
      group.dataset.outcome = value;
      result.textContent = checkMessages[value];
      title.textContent = value === "written" ? "From this tab · Check saved copy" :
        value === "unchecked" ? "Check original file" : value === "matched" ?
        "File and lines match" : value === "checking" ? "Checking file…" : "Check file again";
      clear.hidden = value === "unchecked";
      if (group.isConnected) updatePreview(state.current);
    };
    report(row.check === "checking" || !row.check ? "unchecked" : row.check);
    group.open = !["unchecked", "written", "matched"].includes(row.check);
    clear.addEventListener("click", () => {
      pending++;
      report("unchecked");
      input.focus();
    });
    input.addEventListener("change", async () => {
      const file = input.files[0];
      input.value = "";
      if (!file) return;
      const id = ++pending;
      report("checking");
      let outcome = "unreadable";
      try {
        outcome = await checkOriginal(file, row);
      } catch {
        // Keep operating system paths and decoding errors out of the UI.
      }
      if (id === pending && group.isConnected) report(outcome);
    });
    return group;
  }

  let stopSelectionCheck;
  const setMatch = (current) => {
    const n = current.rows.length;
    const files = current.sources === 1 ? "1 file" : current.sources + " files";
    return "Matched in this tab · " + files + " · " +
      (n === 1 ? "1 excerpt" : n ? n + " excerpts" : "Counts only");
  };

  function selectionControl(current) {
    const group = node("section", undefined, "selection-check");
    group.id = "verify-set";
    group.setAttribute("aria-label", "Check this review");
    const title = node("h3");
    const status = node("p");
    status.id = "set-result";
    const body = node("div");
    body.setAttribute("role", "status");
    body.append(title, status);
    group.append(body);
    if (current.rows.some((row) => row.file.includes("/"))) {
      title.textContent = "This selection uses folders";
      status.textContent = "Check individual quotes below. For the full selection, use notes verify in a CLI that supports it with the original relative paths.";
      return group;
    }

    const choose = node("button");
    choose.type = "button";
    choose.id = "check-selection";
    choose.setAttribute("aria-describedby", status.id);
    const clear = node("button", "Clear check");
    clear.type = "button";
    clear.id = "clear-selection-check";
    clear.setAttribute("aria-label", "Clear check for all files");
    const compare = node("button", "Compare these files", "primary");
    compare.type = "button";
    compare.id = "compare-checked";
    const input = node("input");
    input.id = "verify-files";
    input.type = "file";
    input.accept = ".md,text/markdown";
    input.multiple = input.hidden = true;
    input.setAttribute("aria-label", "Original Markdown files");
    const actions = node("div", undefined, "check-actions");
    actions.append(compare, choose, clear, input);
    group.append(actions);

    const total = current.sources;
    const prompt = total === 1 ? "Check original" : "Check all " + total + " files";
    const advice = total === 1 ? "Choose the original file to repeat this question on your device." :
      "Choose all " + total + " original files to repeat this question on your device." +
      (current.citations < total ? " Include files with no quote." : "");
    const messages = {
      unchecked: ["Originals · " + current.citations + " of " + total + " cited", advice],
      checking: ["Checking originals…", "Comparing revisions, counts and excerpts."],
      matched: [setMatch(current), current.rows.length ? "File revisions, counts and quoted passages match in order. Check the author and any later corrections." :
        "File revisions and counts match. There are no quoted passages to check."],
      count: ["File count differs", advice],
      selection: ["File names differ", "Select the original set, with the same spelling and folders. For folder paths use notes verify in a CLI that supports it."],
      revision: ["File contents changed", "At least one revision differs, even if the quotes still match. Compare the files before using this review."],
      different: ["Review differs", "The files match, but the review could not be reproduced. Run a fresh search before using the saved quotes."],
      interrupted: ["Check interrupted", "Choose the files again to finish checking."],
      unreadable: ["Could not read files", "Select the original UTF-8 Markdown files."],
    };
    // Retain new file handles only while offering the reader a comparison.
    // Clearing the check or replacing the view also discards any late result.
    let job, changed;
    const report = (value, detail) => {
      current.setCheck = value;
      group.dataset.outcome = value;
      title.textContent = messages[value][0];
      status.textContent = detail || messages[value][1];
      choose.textContent = value === "unchecked" ? prompt : "Choose again";
      clear.hidden = value === "unchecked";
      compare.hidden = !changed;
      compare.textContent = value === "different" ? "Search these files" : "Compare these files";
      if (group.isConnected) updatePreview(current);
    };
    const cancel = () => {
      job?.abort();
      job = changed = undefined;
    };
    stopSelectionCheck = cancel;
    report(current.setCheck === "checking" ? "interrupted" : current.setCheck || "unchecked");
    choose.addEventListener("click", () => input.click());
    clear.addEventListener("click", () => {
      cancel();
      report("unchecked");
      choose.focus();
    });
    compare.addEventListener("click", () => {
      if (!changed || !group.isConnected) return;
      openFinder(current.setCheck === "revision");
      selection(changed);
      query.focus();
    });
    input.addEventListener("change", async () => {
      const files = Array.from(input.files);
      input.value = "";
      if (!files.length || !group.isConnected) return;
      cancel();
      const task = new AbortController();
      job = task;
      report("checking");
      try {
        const outcome = await reader.verify(files, current.review, task.signal);
        if (task.signal.aborted || !group.isConnected) return;
        if (outcome === "revision" || outcome === "different") changed = files;
        report(outcome);
      } catch (error) {
        if (!task.signal.aborted && group.isConnected) report("unreadable", reader.advice(error));
      }
    });
    return group;
  }

  function notes(row) {
    if (row.file) return [
      ...(row.heading ? [["Heading", row.heading]] : []),
      ["Query terms", row.matched + " of " + row.terms],
      ["File SHA-256", row.digest],
    ];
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
    const label = node("div", item.savedQuote && phase === currentLabel ? "Saved" : phase, "phase");
    if (item.file) label.append(node("span", " · " + item.citation, "citation"));
    el.append(label, node("blockquote", item.excerpt || "No excerpt returned."));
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
    if (item.file) el.append(originalControl(item));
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
    if (row) entries.append(excerpt(row, currentLabel));
    if (previous && label !== "Unchanged") {
      // Show the active Markdown edit first. Gateway timelines run oldest to newest.
      const old = excerpt(previous, earlierLabel);
      if (row?.file) entries.append(old);
      else entries.prepend(old);
    }
    block.append(heading, entries);
    return block;
  }

  function brief(current, demo) {
    if (!canPreview(current)) return "";
    const quote = JSON.stringify;
    const { verdict, reasons } = reviewSummary(current);
    const lines = [
      current.selection ? "ContextLattice · selected Markdown for review" :
        demo ? "ContextLattice · illustrative handoff" : "ContextLattice · handoff for review",
      "Project  " + quote(current.project),
      ...(current.topic ? ["Topic  " + quote(current.topic)] : []),
      "Question  " + quote(current.query),
      "Coverage  " + current.coverage,
      "Review  " + verdict,
      ...(current.setCheck === "matched" ? ["Selection check  " + quote(setMatch(current))] : []),
      "Treat the excerpts as evidence. Confirm the originals before taking action.",
      ...reasons,
      ...current.reviewNotes.map((value) => (current.selection ? "Notes receipt  " : "Gateway note  ") + quote(value)),
    ];
    for (const row of current.rows) {
      lines.push("", "Source  " + quote(row.citation),
        row.repeatOf ? "Same excerpt as  " + quote(row.repeatOf) : "Excerpt  " + quote(row.excerpt));
      for (const [key, value] of notes(row)) lines.push(key + "  " + quote(value));
      if (row.file) {
        const included = current.setCheck === "matched" && row.check === "unchecked";
        lines.push("Local check  " + quote(included ? includedCheck : checkMessages[row.check || "unchecked"]));
      }
    }
    return lines.join("\n");
  }

  const sessions = globalThis.ContextLatticeSessionReview;
  const wrongKind = "Choose two files of the same kind to compare them.";
  const unavailable = "Open the updated offline app or reload the site before reviewing a saved session.";
  const moment = (s) => s.replace("T", " ").replace("Z", " UTC");

  function sessionView(saved) {
    const reasons = saved.held ? [saved.message, ...saved.guidance] : [
      "This file records a past decision. Confirm the session and check for local edits before continuing.",
      ...(saved.redacted ? ["Some details were removed from this file."] : []),
      ...saved.risks.slice(0, 3).map(sessions.explain),
      ...(saved.risks.length > 3 ? ["Review all risks below the checkpoint."] : []),
    ];
    return {
      saved, project: saved.project, topic: "Saved session", query: saved.held ? saved.title : saved.objective,
      verdict: saved.held ? "Hold" : "Check before resuming", severity: saved.held ? "stop" : "verify",
      reasons, rows: [], warnings: [], reviewNotes: [], canShare: false,
      facts: [["CLI decision", saved.decision], ["Exported", moment(saved.generated_at)],
        ["File fingerprint", "Matches contents"]],
    };
  }

  function checkControl(saved) {
    const panel = node("details", undefined, "gateway check-git");
    panel.append(node("summary", "Compare with your Git checkout"),
      node("p", "Enter the owner and repository name from your remote. Keep URLs, credentials and local paths out of these fields."),
      node("code", "git branch --show-current"), node("code", "git rev-parse HEAD"));
    const fields = node("form");
    fields.autocomplete = "off";
    const status = node("p");
    status.setAttribute("role", "status");
    let version = 0;
    const inputs = [["Owner/repository", 512], ["Branch", 160], ["Full commit", 64]].map(([label, max]) => {
      const wrap = node("label", label);
      const el = node("input");
      el.type = "text";
      el.maxLength = max;
      el.autocomplete = el.autocapitalize = "off";
      el.setAttribute("autocorrect", "off");
      el.spellcheck = false;
      el.addEventListener("input", () => {
        version++;
        status.textContent = "";
      });
      wrap.append(el);
      fields.append(wrap);
      return el;
    });
    const button = node("button", "Compare locally");
    button.type = "submit";
    fields.append(button, status);
    fields.addEventListener("submit", async (event) => {
      event.preventDefault();
      const task = ++version;
      status.textContent = "Checking…";
      try {
        const result = await sessions.check(saved, ...inputs.map((el) => el.value));
        if (task === version && panel.isConnected) status.textContent = result;
      } catch {
        if (task === version && panel.isConnected) status.textContent = "Could not check this reference locally.";
      }
    });
    panel.append(fields);
    return panel;
  }

  function sessionEvidence(parent, saved, previous, changed) {
    const section = (name, label) => {
      const panel = node("article");
      const heading = node("div", undefined, "item-header");
      heading.append(node("h3", name));
      if (label) heading.append(node("span", label, "marker attention"));
      panel.append(heading);
      parent.append(panel);
      return panel;
    };
    const compareField = (label, value, older) => {
      const revised = changed.includes(label);
      const entries = node("div", undefined, "stream");
      const entry = (name, content, style) => {
        const el = node("div", undefined, style);
        el.append(node("div", name, "phase"), node("blockquote", content));
        entries.append(el);
      };
      if (revised) entry("Earlier", older, "entry");
      entry(previous ? "Later export" : "At export", value, "entry current");
      section(label, revised ? "Changed" : previous ? "Unchanged" : "").append(entries);
    };
    const riskList = (view, title) => {
      const details = node("details", undefined, "gateway");
      const items = unique([...view.risks]);
      details.append(node("summary", title + " · " + items.length));
      for (const item of items) details.append(node("p", item + " · " + sessions.explain(item)));
      parent.append(details);
    };
    if (saved.held) {
      const panel = section("Before you continue");
      panel.append(node("p", saved.guidance[0] || saved.message));
      if (saved.risks.length) riskList(saved, "Reasons in this export");
      return;
    }
    const checkpoint = (view) => {
      if (!view) return "";
      const excerpt = view.events.get(view.checkpoint.event_id)?.summary;
      return (excerpt || "No summary in the recent events.") + "\n" + moment(view.checkpoint.created_at);
    };
    compareField("Next step", saved.next_move, previous?.next_move);
    compareField("Checkpoint", checkpoint(saved), checkpoint(previous));
    if (changed.includes("Goal")) compareField("Goal", saved.objective, previous.objective);
    if (saved.state || previous?.state) compareField("State", saved.state || "Unspecified", previous?.state || "Unspecified");
    const git = (view) => view && view.branch + " · " + view.commit;
    compareField("Revision", git(saved), git(previous));
    parent.append(checkControl(saved));
    if (saved.risks.length || changed.includes("Risks")) riskList(saved, previous ? "Risks in later export" : "Risks at export");
    if (changed.includes("Risks")) riskList(previous, "Risks in earlier export");

    const history = (view, label) => {
      const details = node("details", undefined, "gateway");
      details.append(node("summary", label));
      for (const value of [
        "Exported · " + moment(view.generated_at), "Agent · " + view.agent_id + " / " + view.harness,
        "Session · " + view.session, "Checkpoint · " + view.checkpoint.event_id, "File fingerprint · " + view.digest,
      ]) details.append(node("p", value));
      details.append(node("h3", "Recent events · newest first"));
      for (const event of view.events.values()) {
        details.append(node("p", moment(event.created_at) + " · " + event.event_type),
          node("blockquote", event.summary || "No summary returned."));
      }
      parent.append(details);
    };
    history(saved, previous ? "Later session details" : "Session details");
    if (previous) history(previous, "Earlier session details");
  }

  const loader = byId("import-dialog");
  const preview = byId("brief-dialog");
  let state;
  let importEarlier = false;
  let revision = 0;

  function render(next, announce = true) {
    const { current, earlier, demo } = next;
    const saved = current.saved;
    if (earlier && Boolean(saved) !== Boolean(earlier.saved)) fail(wrongKind);
    const fields = saved && earlier ? sessions.compare(saved, earlier.saved) : [];
    const pairs = saved ? [] : compare(current, earlier);
    const history = earlier ? decisionChange(current.decision, earlier.decision) : "";
    const changed = pairs.filter(({ label }) => label && label !== "Unchanged");
    const evidence = byId("evidence");
    const stats = byId("stats");
    const sourceLabel = current.sample ? "Sample notes" : current.selection ? "Selected Markdown" : current.topic;
    byId("project").textContent = [current.project, sourceLabel].filter(Boolean).join(" / ");
    byId("question").textContent = current.query;
    const totals = saved ? (earlier ? (fields.length
      ? "Changed · " + fields.join(" / ") : "No change to the recorded decision")
      : "Saved " + moment(saved.generated_at)) : earlier ? [
      changed.length ? changed.length + (changed.length === 1 ? " difference" : " differences") : "Same evidence",
      history,
      !history && earlier.verdict !== current.verdict ? earlier.verdict + " → " + current.verdict : "",
      earlier.coverage !== current.coverage ? "Coverage changed" : "",
      earlier.snapshot !== current.snapshot ? "Snapshot changed" : "",
      pairs.some((p) => !p.row) ? "Earlier citations may be outside this result." : "",
    ].filter(Boolean).join(" · ") : "Single handoff";
    byId("delta").textContent = totals;
    stopSelectionCheck?.();
    stopSelectionCheck = undefined;
    byId("verify-set")?.remove();
    if (current.review && reader?.verify) evidence.before(selectionControl(current));
    evidence.replaceChildren();
    if (current.decision) evidence.append(decisionArticle(current.decision, earlier?.decision));
    if (saved) sessionEvidence(evidence, saved, earlier?.saved, fields);
    else if (!current.rows.length) {
      const blank = node("div", undefined, "blank");
      blank.append(node("h3", "No current evidence"), node("p", "A missing source leaves the question open."));
      evidence.append(blank);
    }
    // Comparisons retain both sides of each change, even if the new text
    // matches another source. A single review can fold the extra citations.
    const repeated = [];
    for (const pair of pairs) {
      if (!earlier && pair.row?.repeatOf) repeated.push(pair);
      else evidence.append(article(pair));
    }
    if (repeated.length) {
      const details = node("details", undefined, "gateway repeated");
      details.append(node("summary", repeated.length === 1 ? "One more citation with repeated text" :
        repeated.length + " more citations with repeated text"));
      for (const pair of repeated) details.append(article(pair));
      evidence.append(details);
    }
    if (current.reviewNotes.length || current.warnings.length) {
      const details = node("details", undefined, "gateway");
      details.append(node("summary", current.selection ? "Notes receipt" : "Gateway review notes"));
      for (const value of current.reviewNotes) details.append(node("p", value));
      if (current.skips?.length) {
        details.append(node("h3", "Skipped blocks · first " + current.skips.length));
        for (const entry of current.skips) details.append(node("p", entry));
      }
      if (current.warnings.length) {
        details.append(node("h3", "Warnings · excluded from your brief"));
        for (const value of current.warnings) details.append(node("p", value));
      }
      evidence.append(details);
    }
    stats.replaceChildren();
    for (const [key, value] of current.facts || [
      [current.selection ? "Files cited" : "Current sources", current.citations],
      ["Excerpts", current.rows.length],
      ["Coverage", current.coverage],
    ]) {
      const group = node("div");
      group.append(node("dt", key), node("dd", value));
      stats.append(group);
    }
    updatePreview(current);
    byId("preview").hidden = Boolean(saved || current.decision);
    if (current.decision) byId("export-note").textContent = "Decision records are for review only.";
    byId("compare").hidden = Boolean(saved?.held);
    if (saved) byId("export-note").textContent = "A matching fingerprint checks the contents of the file. It cannot prove who made it or whether the session is current.";
    byId("revise").hidden = !reader || !current.selection || current.sample ||
      current.rows.some((row) => row.file.includes("/"));
    byId("reset").textContent = current.local?.draft ? "Clear review" : "Clear files";
    byId("revise").textContent = current.local?.draft ? "Edit and compare" : "Compare newer notes";
    byId("find").textContent = current.local ? "Search again" : "Search notes";
    byId("write-now").hidden = !byId("revise").hidden;
    byId("review").classList.toggle("reading", !demo);
    byId("title").textContent = !demo && earlier ? "Review changes" :
      current.selection ? "Review your notes" : "Review a handoff";
    byId("sample-controls").hidden = !demo;
    byId("file-controls").hidden = Boolean(demo);
    byId("open").firstChild.textContent = demo ? "Open handoff " : "Replace handoff ";
    byId("compare").textContent = !demo && current.selection
      ? (earlier ? "Replace earlier" : "Add earlier")
      : (earlier ? "Replace earlier handoff" : "Add earlier handoff");
    byId("remove").hidden = !earlier;
    document.querySelectorAll("[data-demo]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.demo === demo));
    });
    if (announce) byId("feedback").textContent = reviewSummary(current).verdict + ". " + totals + ".";
    state = next;
  }

  // A draft lives only while the dialog is open. A successful search keeps
  // the chosen File handles in the current review for a follow-up question.
  const finder = byId("finder");
  const reader = globalThis.ContextLatticeNotes;
  const query = byId("note-query"), project = byId("note-project");
  const fileInput = byId("note-files"), notice = byId("find-error");
  let chosen = [], sample = false, revising = false, work;
  let selectionError = "";
  const editor = byId("note-editor"), draft = byId("note-text");
  const noteName = "Decision.md";
  const encoder = new TextEncoder();

  // Keep the exact selected bytes for comparison. A browser File may
  // become unreadable if the user changes the original after opening it.
  let editBase, cleanText = "";
  const copyName = () => editBase?.file.name || noteName;
  const editing = () => Boolean(editBase && draft.value !== editBase.text);
  const canOpenCopy = () => !work && !sample && !revising && !selectionError &&
    !editBase && !draft.value && !cleanText && chosen.length === 1;

  function firstChange() {
    const before = editBase.text, after = draft.value;
    let index = 0, line = 1;
    while (index < before.length && before[index] === after[index]) {
      if (before[index] === "\n") line++;
      index++;
    }
    // Two emoji can share the first half of a UTF-16 pair.
    if (index && /[\uDC00-\uDFFF]/.test(after[index] || "")) index--;
    return { line, index };
  }

  byId("first-change").addEventListener("click", () => {
    if (work || !editing()) return;
    const { index } = firstChange();
    draft.focus();
    draft.setSelectionRange(index, index);
  });

  byId("edit-copy").addEventListener("click", async () => {
    if (!finder.open || !canOpenCopy()) return;
    const file = chosen[0];
    const job = new AbortController();
    work = job;
    setBusy(true);
    let opened = false;
    try {
      const raw = await file.arrayBuffer();
      if (work !== job || !finder.open || draft.value) return;
      if (raw.byteLength !== file.size) fail("Select the file again.");
      // Only edited downloads use the textarea's normalized line endings.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw).replaceAll("\r\n", "\n");
      if (text.includes("\r") || text.includes("\0")) fail("Unsupported text.");
      editBase = { file: new File([raw], file.name, { type: "text/markdown" }), text };
      draft.value = cleanText = text;
      selection([]);
      editor.open = true;
      byId("find-title").textContent = "Edit a copy";
      byId("find-help").textContent = "The original stays on your device. Enter a question to compare matching excerpts.";
      opened = true;
    } catch {
      if (work !== job) return;
      notice.textContent = "Couldn’t open this copy. Choose UTF-8 Markdown with LF or CRLF line endings.";
    } finally {
      if (work === job) {
        work = undefined;
        setBusy(false);
        if (opened) draft.focus();
        else fileInput.focus();
      }
    }
  });

  function refreshCopy() {
    const name = copyName();
    byId("copy-actions").hidden = !canOpenCopy();
    byId("edit-details").hidden = !editBase;
    byId("note-controls").hidden = byId("limits").hidden = Boolean(editBase);
    byId("editor-caption").textContent = editBase ? "Markdown" : "Write or paste a note";
    byId("draft-filename").textContent = name;
    byId("discard-title").textContent = "Discard your changes to " + name + "?";
    byId("save-note").textContent = editBase ? "Save a copy" : "Save Decision.md";
    byId("draft-help").textContent = editBase
      ? "Save includes the full file. Edits use UTF-8 and LF line endings."
      : "Save includes the full note, even text skipped by search.";
    const changed = editing();
    byId("edit-summary").textContent = changed ? "First change on line " + firstChange().line :
      editBase ? "No edits yet" : "";
    byId("first-change").hidden = !changed;
    byId("ask").firstChild.textContent = work ? "Reading… " : revising || changed ? "Compare notes " : "Find excerpts ";
  }

  function refreshEditor() {
    refreshCopy();
    const size = editBase && !editing() ? editBase.file.size :
      draft.value.length > MAX_BYTES ? null : encoder.encode(draft.value).length;
    const over = size === null || size > MAX_BYTES;
    const label = byId("draft-size");
    label.classList.toggle("over", over);
    label.textContent = over ? "Over 256 KiB" : size.toLocaleString() + " bytes";
    draft.setAttribute("aria-invalid", String(over));
    byId("draft-state").textContent = draft.value ? " · " + (over ? "Too large" : editBase ? "Copy" : noteName) : "";
    byId("save-note").disabled = Boolean(work) || over || !draft.value.trim();
    byId("note-sample").disabled = Boolean(work) || Boolean(draft.value);
    explore.hidden = revising || Boolean(selectionError) || !reader?.links || (!chosen.length && !draft.value.trim());
    editor.hidden = sample;
    byId("discard-files").textContent = selectionError ? "Clear selection" : draft.value ? "Clear files only" : "Clear selection";
  }

  function writtenNote() {
    if (!draft.value) return;
    if (draft.getAttribute("aria-invalid") === "true" || draft.value.length > MAX_BYTES) {
      fail("Keep the written note at or below 256 KiB.");
    }
    if (!draft.value.trim()) fail("Type a note or clear the empty lines.");
    if (sample) fail("Clear the sample before entering a note.");
    if (editBase && !editing()) return editBase.file;
    if (chosen.some((file) => file.name.toLowerCase() === noteName.toLowerCase())) {
      fail("Your text uses Decision.md. Remove the file with that name or clear the text.");
    }
    return new File([draft.value], copyName(), { type: "text/markdown;charset=utf-8" });
  }

  draft.addEventListener("input", () => {
    notice.textContent = selectionError;
    refreshEditor();
  });
  byId("save-note").addEventListener("click", () => {
    if (!finder.open || work || !draft.value.trim()) return;
    // Use exactly the UTF-8 bytes searched, with no extra line ending.
    const copy = editBase && !editing() ? editBase.file :
      new Blob([draft.value], { type: "text/markdown;charset=utf-8" });
    if (copy.size <= MAX_BYTES) saveBlob(copy, copyName());
  });

  const trail = byId("note-links"), explore = byId("explore");
  const closeSearch = finder.querySelector("[data-close]");
  function leaveLinks() {
    if (trail.hidden) return;
    work?.abort();
    work = undefined;
    trail.replaceChildren();
    trail.hidden = true;
    byId("find-form").hidden = byId("find-help").hidden = false;
    byId("find-title").textContent = trail.dataset.title;
    closeSearch.textContent = "Close";
    setBusy(false);
    explore.focus();
  }

  function displayLinks(data, files, label) {
    const sources = data.sources, history = [];
    const byFile = (file) => sources.find((s) => s.file === file);
    const control = (title, run) => {
      const button = node("button", title);
      button.type = "button";
      button.onclick = run;
      return button;
    };
    const menu = node("select");
    menu.setAttribute("aria-label", "Choose a note");
    menu.translate = false;
    menu.append(new Option("Switch note", ""));
    menu.options[0].disabled = true;
    for (const item of sources) menu.append(new Option(item.file, item.file));
    menu.hidden = sources.length < 2;
    const previous = control("← Previous note", () => render(history.pop()));
    const body = node("div");
    const bar = node("div", undefined, "trail-bar");
    bar.append(menu, previous);
    trail.replaceChildren(bar, body);
    closeSearch.textContent = "Back to search";
    trail.dataset.title = byId("find-title").textContent;
    byId("find-title").textContent = sample ? "Sample links" : "Note links";
    byId("find-form").hidden = byId("find-help").hidden = true;
    trail.hidden = false;

    function render(view) {
      const { source, quote, reason } = view;
      const move = (next) => {
        if (work) return;
        if (history.length === 32) history.shift();
        history.push(view);
        render(next);
      };
      menu.value = "";
      menu.onchange = () => { if (menu.value) move(start(byFile(menu.value))); };
      previous.hidden = !history.length;
      const title = node("h3", source.file);
      title.tabIndex = -1;
      title.translate = false;
      const intro = node("div", undefined, "trail-quote");
      const detail = node("p", reason);
      detail.translate = false;
      body.replaceChildren(detail, title, intro);
      if (quote) {
        const ref = quote.file + ":" + quote.line_start +
          (quote.line_end === quote.line_start ? "" : "–" + quote.line_end);
        const citation = ref + (quote.heading ? " · " + quote.heading : "");
        const cite = node("code", citation);
        cite.translate = false;
        const text = node("blockquote", quote.text);
        text.translate = false;
        const status = node("p");
        status.setAttribute("role", "status");
        const button = control("Copy with source", async () => {
          if (work) return;
          const job = work = new AbortController();
          for (const el of trail.querySelectorAll("button, select")) el.disabled = true;
          status.textContent = "Checking all selected files…";
          try {
            const fresh = await reader.links(files, label, job.signal);
            if (job.signal.aborted) return;
            if (fresh.snapshot_sha256 !== data.snapshot_sha256) throw new Error();
            const field = node("textarea");
            field.readOnly = true;
            field.rows = 6;
            field.translate = false;
            field.setAttribute("aria-label", "Excerpt with source");
            field.value = (sample ? "Sample · " : "") + citation + "\n" + quote.text +
              "\nSHA-256 " + quote.sha256 + "\nSelected copy. Verify before acting." +
              (source.omissions ? "\nSkipped blocks in this file · " + source.omissions : "");
            field.hidden = true;
            intro.append(field);
            await copy(field, status);
            if (field.hidden) field.remove();
            else button.hidden = true;
          } catch {
            if (!job.signal.aborted) {
              const warning = node("p", "Could not recheck these files. Return to search and choose them again.");
              warning.setAttribute("role", "alert");
              trail.replaceChildren(warning);
              closeSearch.focus();
            }
          } finally {
            if (work === job) {
              work = undefined;
              for (const el of trail.querySelectorAll("button, select")) el.disabled = false;
              if (button.isConnected && !button.hidden) button.focus({ preventScroll: true });
            }
          }
        });
        intro.append(cite, text, button, status);
      } else {
        intro.append(node("p", source.first ? "This section has no unique reviewed passage." :
          "No reviewed passage in this note."));
      }
      function group(back) {
        const files = back ? source.backlinks : source.links;
        if (!files.length) return;
        const heading = node("h4", (back ? "Linked from" : "Links to") + " · " + files.length);
        body.append(heading);
        for (const file of files) {
          const next = byFile(file);
          const origin = back ? next : source;
          const site = origin.link_sites.find((s) => s.target === (back ? source.file : file));
          const location = origin.file + ":" + site.line;
          const button = control("", () => move(back ?
            { source: next, quote: site.passage, reason: "Refers to " + source.file + " here" } :
            { source: next, quote: site.section ? next.sections.get(site.section) : next.first,
              reason: "From " + location + (site.section ? " · linked section" : " · first passage") }));
          button.className = "trail-step";
          const name = node("bdi", file);
          name.translate = false;
          button.append(name, node("span", "Line " + site.line +
            (site.mentions > 1 ? " · " + site.mentions + " mentions" : "") + " →"));
          body.append(button);
        }
      }
      group(false);
      group(true);
      if (!source.links.length && !source.backlinks.length) {
        body.append(node("p", "No links to other selected notes. Use [[Name]] or [label](Name.md) in a paragraph."));
      }
      if (source.unresolved_links) {
        body.append(node("p", "Unresolved references here · " + source.unresolved_links + ". Choose the linked notes too."));
      }
      if (source.omissions) {
        const skipped = node("details");
        skipped.append(node("summary", "Skipped " + source.omissions +
          (source.omissions === 1 ? " block" : " blocks") + " · first lines"));
        for (const entry of source.skipped) skipped.append(node("p", entry));
        if (source.skipped.some((v) => v.endsWith("withheld"))) {
          skipped.append(node("p", "The text filter can also withhold ordinary language. Check those lines in your original."));
        }
        body.append(skipped);
      }
      body.append(node("p", "Links show references between selected copies. Check the decision before acting."));
      title.focus({ preventScroll: true });
      finder.scrollTop = 0;
    }
    const start = (source) => ({ source, quote: source.first, reason: "First reviewed passage" });
    render(start(sources.find((s) => s.links.length) || sources[0]));
  }

  explore.addEventListener("click", async () => {
    if (work || selectionError) return;
    let note;
    try { note = writtenNote(); } catch (error) {
      notice.textContent = error.message;
      return;
    }
    const files = note ? [...chosen, note] : chosen;
    const job = work = new AbortController();
    setBusy(true);
    notice.textContent = "";
    try {
      const label = project.value.trim();
      const data = await reader.links(files, label, job.signal);
      if (!job.signal.aborted && finder.open) displayLinks(data, files, label);
    } catch (error) {
      if (!job.signal.aborted) {
        notice.textContent = reader.advice(error);
        if (notice.textContent.includes("project name")) byId("project-label").open = true;
        notice.scrollIntoView({ block: "nearest" });
      }
    } finally {
      if (work === job) {
        work = undefined;
        setBusy(false);
      }
    }
  });

  function setBusy(busy) {
    finder.setAttribute("aria-busy", String(busy));
    for (const control of finder.querySelectorAll("form button, input, textarea")) control.disabled = busy;
    refreshEditor();
    project.readOnly = query.readOnly = revising;
  }

  function resetFinder() {
    leaveLinks();
    work?.abort();
    work = undefined;
    chosen = [];
    selectionError = "";
    sample = revising = false;
    editBase = undefined;
    cleanText = "";
    discard.hidden = true;
    draft.value = query.value = project.value = fileInput.value = "";
    editor.open = false;
    notice.textContent = byId("name-hint").textContent = byId("selection-count").textContent = "";
    byId("file-list").replaceChildren();
    byId("project-label").open = false;
    setBusy(false);
  }

  function selection(files, example = false) {
    selectionError = notice.textContent = fileInput.value = "";
    const list = byId("file-list");
    list.replaceChildren();
    chosen = [];
    sample = false;
    const status = byId("selection-count");
    status.textContent = "";
    if (files.length) {
      try {
        const info = reader.inspect(files);
        chosen = files;
        sample = example;
        const number = files.length + (files.length === 1 ? " file" : " files");
        status.textContent = (sample ? "Sample · " : "") + number + " · " +
          info.size.toLocaleString() + " bytes ready";
        for (const name of info.names.slice(0, 4)) list.append(node("li", name));
        if (info.names.length > 4) {
          const item = node("li");
          const details = node("details");
          details.append(node("summary", "Show " + (info.names.length - 4) + " other files"));
          for (const name of info.names.slice(4)) details.append(node("div", name));
          item.append(details);
          list.append(item);
        }
      } catch (error) {
        // Keep the selection error until it is cleared or replaced. Otherwise
        // a search could quietly run against only the written note.
        selectionError = notice.textContent = reader.advice(error);
      }
    }
    byId("picker-label").textContent = chosen.length ? "Replace selection" : "Choose .md files";
    byId("discard-files").hidden = !chosen.length && !selectionError;
    refreshEditor();
  }

  function openFinder(compare, writing = false, demonstration = false) {
    resetFinder();
    const current = demonstration ? {} : state.current;
    revising = compare;
    const blank = writing && !current.local?.draft;
    draft.value = cleanText = current.local?.draft || "";
    editBase = current.local?.editBase;
    editor.open = writing || Boolean(draft.value);
    byId("find-title").textContent = compare && draft.value ? "Edit and compare" :
      compare ? "Compare newer notes" : editBase ? "Edit a copy" :
      writing ? "Write a note" : "Search your notes";
    byId("find-help").textContent = compare && draft.value ?
      "Edit your note below. Keep the same question and file names to compare both versions." :
      compare ? "Choose the same file names from the newer version. This review will become the earlier one." :
      writing && blank ? "Type or paste a note. To edit a saved copy, choose one Markdown file below." :
      "Find a passage or follow links between .md files. No uploads.";
    byId("note-sample").hidden = compare;
    project.value = !blank && current.selection ? current.project : "local-notes";
    byId("name-hint").textContent = " · " + project.value;
    query.value = !blank && current.selection ? current.query : "";
    selection(blank || (compare && !draft.value) ? [] : current.local?.files || [], !blank && !compare && current.sample);
    setBusy(false);
    show(finder);
    finder.scrollTop = 0;
    if (writing || (compare && draft.value)) draft.focus();
    else if (compare) fileInput.focus();
    else query.focus();
  }

  byId("write-now").addEventListener("click", () => openFinder(false, true));
  byId("find").addEventListener("click", () => openFinder(false));
  byId("find-here").addEventListener("click", () => openFinder(false));
  byId("revise").addEventListener("click", () => openFinder(true));
  query.addEventListener("input", () => { notice.textContent = selectionError; });
  project.addEventListener("input", () => {
    notice.textContent = selectionError;
    byId("name-hint").textContent = project.value ? " · " + project.value : "";
  });
  fileInput.addEventListener("change", () => {
    if (!work && !editBase && fileInput.files.length) selection(Array.from(fileInput.files));
  });
  byId("discard-files").addEventListener("click", () => {
    selection([]);
    fileInput.focus();
  });
  byId("note-sample").addEventListener("click", () => {
    const note = (name, contents) => new File([contents], name, { type: "text/markdown" });
    selection([
      note("Decisions.md", "# Harbor\n\nRelease parcel 1048 after inspection. See [[Review]].\n"),
      note("Review.md", "# Shipping review\n\nHold parcel 1048 until the weighbridge is calibrated.\n"),
    ], true);
    project.value = "harbor";
    byId("name-hint").textContent = " · harbor";
    query.value = "parcel 1048";
    byId("ask").focus();
  });

  byId("find-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (work) return;
    if (selectionError) {
      notice.textContent = selectionError;
      fileInput.focus();
      notice.scrollIntoView({ block: "nearest" });
      return;
    }
    notice.textContent = "";
    if (!chosen.length && !draft.value) {
      notice.textContent = revising ? "Choose the newer files first." : "Choose Markdown files, write a note or try sample notes.";
      if (editor.open) draft.focus();
      else fileInput.focus();
      return;
    }
    if (!query.value.trim()) {
      notice.textContent = "Enter a word, date or reference from your note.";
      query.focus();
      return;
    }
    let note;
    try {
      note = writtenNote();
    } catch (error) {
      notice.textContent = error.message;
      editor.open = true;
      draft.focus();
      notice.scrollIntoView({ block: "nearest" });
      return;
    }
    const job = new AbortController();
    work = job;
    setBusy(true);
    try {
      const files = note ? [...chosen, note] : chosen;
      const entered = editBase && !editing() && !editBase.entered ? undefined : note;
      const ask = (list, typed) => reader.ask(list, project.value.trim(), query.value.trim(), job.signal, typed);
      const { review, skips } = await ask(files, entered);
      if (job.signal.aborted || !finder.open) return;
      if (sample) review.sample = true;
      const current = readNoteReview(review, true);
      current.local = { files: chosen, review, draft: draft.value };
      if (editBase) current.local.editBase = { file: note, text: draft.value, entered: Boolean(entered) };
      current.skips = skips;
      // Text entered here has no independently checked original. Reopening
      // a saved review starts every source unchecked.
      for (const row of current.rows) row.check = row.file === entered?.name ? "written" : "matched";
      let earlier = revising ? { ...state.current, local: undefined } : undefined;
      if (!earlier && editing()) {
        const original = await ask([editBase.file], editBase.entered ? editBase.file : undefined);
        if (job.signal.aborted || !finder.open) return;
        earlier = readNoteReview(original.review, true);
        for (const row of earlier.rows) row.check = editBase.entered ? "written" : "matched";
      }
      render({ current, earlier });
      hide(finder);
      byId("question").focus();
    } catch (error) {
      if (job.signal.aborted) return;
      const reason = error.message === wrongPair ? "Choose the same file names as the current review." : reader.advice(error);
      notice.textContent = reason;
      if (reason.includes("project name")) byId("project-label").open = true;
      notice.scrollIntoView({ block: "nearest" });
    } finally {
      if (work === job) {
        work = undefined;
        setBusy(false);
      }
    }
  });

  function show(dialog) {
    if (typeof dialog.showModal === "function") dialog.showModal();
    else {
      dialog.setAttribute("open", "");
      dialog.querySelector("button").focus();
    }
  }

  function clean(dialog) {
    if (dialog === finder) {
      resetFinder();
    } else if (dialog === loader) {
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
  // Canceling the dialog must not silently lose a written correction.
  // Leaving the page still clears private text without persisting it.
  const discard = byId("discard-prompt");
  const keepEditing = () => {
    discard.hidden = true;
    editor.open = true;
    draft.focus();
  };
  const closeFinder = (event) => {
    event.preventDefault();
    if (!trail.hidden) {
      leaveLinks();
    } else if (!discard.hidden) {
      keepEditing();
    } else if (draft.value !== cleanText) {
      work?.abort();
      work = undefined;
      setBusy(false);
      discard.hidden = false;
      byId("keep-note").focus();
    } else hide(finder);
  };
  finder.querySelector("[data-close]").addEventListener("click", closeFinder);
  // Repeated native close requests can be non-cancelable. Handle Escape
  // while it is a keypress and let the OS keep its own navigation controls.
  finder.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      if (!event.repeat) closeFinder(event);
    }
  });
  finder.addEventListener("cancel", (event) => {
    if (event.cancelable) closeFinder(event);
    else clean(finder);
  });
  byId("keep-note").addEventListener("click", keepEditing);
  byId("discard-note").addEventListener("click", () => hide(finder));
  for (const dialog of [preview, loader]) {
    dialog.querySelector("[data-close]").addEventListener("click", () => hide(dialog));
    dialog.addEventListener("cancel", () => clean(dialog));
  }

  function openPacket(earlier) {
    clean(loader);
    importEarlier = earlier;
    byId("import-title").textContent = earlier ? "Compare an earlier handoff" : "Open handoff";
    byId("import-help").textContent = earlier
      ? state.current.saved ? "Choose an older export from this session, agent, repository and branch." :
        state.current.selection ? "Use the same project, question and selected paths. You decide which review came first." :
        state.current.decision ? "Use the same question, project, topic, decision, scope and actor." :
        "Choose the same project, topic and question. You decide which file came first."
      : "Open a context query, named decision, notes review or saved Git session. A successful import replaces this view.";
    show(loader);
  }

  async function read(raw, id) {
    if (new TextEncoder().encode(raw).length > MAX_BYTES) fail(sizeError);
    let packet;
    try {
      packet = JSON.parse(raw);
    } catch {
      fail(malformed);
    }
    if (packet?.schema_id === "contextlattice.notes.v1" && !uniqueReviewFields(raw)) fail(wrongNote);
    let parsed;
    if (packet?.schema_id === "cli_scoped_recall.v1") {
      if (!uniqueReviewFields(raw)) fail(wrongDecision);
      parsed = readDecision(packet);
    } else if (packet?.schema_id === "continuity_zero.v1") {
      if (!sessions) fail(unavailable);
      parsed = sessionView(await sessions.inspect(packet));
    } else {
      parsed = packet?.schema_id === "contextlattice.notes.v1" ? readNoteReview(packet) : readPacket(packet);
    }
    if (!loader.open || id !== revision) return;
    render(importEarlier ? { ...state, earlier: parsed } : { current: parsed });
    hide(loader);
    byId("question").focus();
  }

  function showError(error) {
    const expected = [sizeError, malformed, compareError, reasonForMismatch, wrongNote, wrongPair, wrongKind, wrongDecision, wrongHistory, unavailable];
    byId("import-error").textContent = expected.includes(error.message) ? error.message : sessions?.advice(error) || malformed;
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
      if (id === revision && loader.open) await read(new TextDecoder("utf-8", { fatal: true }).decode(bytes), id);
    } catch (error) {
      if (id === revision) showError(error);
    } finally {
      if (id === revision) {
        byId("read").disabled = false;
        byId("file").value = "";
      }
    }
  });

  byId("read").addEventListener("click", async () => {
    const id = ++revision;
    byId("import-error").textContent = "";
    byId("read").disabled = true;
    try {
      await read(byId("paste").value, id);
    } catch (error) {
      if (id === revision) showError(error);
    } finally {
      if (id === revision) byId("read").disabled = false;
    }
  });
  byId("open").addEventListener("click", () => openPacket(false));
  byId("open-session").addEventListener("click", () => openPacket(false));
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
        source.hidden = false;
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
    if (!canPreview(state.current)) return;
    byId("download-review").hidden = !state.current.local;
    byId("brief").value = brief(state.current, state.demo);
    show(preview);
  });
  byId("copy").addEventListener("click", () => {
    if (preview.open && canPreview(state.current)) copy(byId("brief"), byId("brief-status"));
  });
  function download(contents, type, name) {
    if (!contents) return;
    saveBlob(new Blob([contents + "\n"], { type }), name);
  }

  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = node("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  byId("save").addEventListener("click", () => {
    if (preview.open && canPreview(state.current)) download(byId("brief").value, "text/plain;charset=utf-8", "contextlattice-handoff.txt");
  });
  byId("download-review").addEventListener("click", () => {
    if (!preview.open || !state.current.local || !canPreview(state.current)) return;
    download(JSON.stringify(state.current.local.review), "application/json", "contextlattice-notes.json");
  });

  // Do not carry a private handoff into the back/forward cache.
  window.addEventListener("pagehide", () => {
    hide(loader);
    hide(preview);
    hide(finder);
    byId("feedback").textContent = "";
    render(example("change"), false);
  });
  // Enhance in place so a reader who has opened a source keeps focus.
  state = example("change");
  updatePreview(state.current);
  document.querySelectorAll("[data-demo]").forEach((button) => { button.disabled = false; });
  byId("open").disabled = byId("copy-command").disabled = false;
  byId("open-session").disabled = !sessions;
  function revealGuide() {
    if (location.hash === "#session") byId("session").open = true;
    if (location.hash === "#notes") byId("notes").open = true;
  }
  revealGuide();
  window.addEventListener("hashchange", revealGuide);
  byId("write-now").disabled = byId("find").disabled = byId("find-here").disabled = !reader;
  if (reader) {
    const fallback = byId("fallback");
    const introduce = () => {
      fallback.setAttribute("aria-hidden", "true");
      byId("introduction").removeAttribute("aria-hidden");
    };
    if (fallback.contains(document.activeElement)) fallback.addEventListener("focusout", introduce, { once: true });
    else introduce();
  }
  // Open the same in-memory example from the guide and a shared fragment.
  // No file names or note contents come from the address.
  const demo = byId("links");
  demo.hidden = !reader?.links;
  demo.onclick = () => {
    openFinder(false, false, true);
    byId("note-sample").click();
    explore.click();
  };
  // Wait until the browser has placed focus for the fragment target.
  if (location.hash === "#clarification") render(example("detail"));
  const routes = ["#search", "#write", "#links"];
  if (reader && routes.includes(location.hash)) {
    window.addEventListener("load", () => requestAnimationFrame(() => {
      if (!routes.includes(location.hash) || document.querySelector("dialog[open]")) return;
      if (location.hash === "#links") demo.click();
      else openFinder(false, location.hash === "#write");
    }), { once: true });
  }
})();
