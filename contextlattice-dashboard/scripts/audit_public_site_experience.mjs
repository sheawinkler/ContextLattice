import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const baseUrl = process.env.PUBLIC_SITE_BASE_URL || "http://127.0.0.1:4173";
const outputDir = path.resolve(
  process.cwd(),
  process.env.PUBLIC_SITE_AUDIT_DIR || "tests/public-site-audit/current",
);
const browserExecutable = process.env.PUBLIC_SITE_BROWSER_EXECUTABLE
  || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const defaultRoutes = [
  "/",
  "/docs/",
  "/docs/getting-started/",
  "/docs/concepts/",
  "/docs/cli/",
  "/docs/integrations/",
  "/docs/operations/",
  "/docs/troubleshooting/",
  "/docs/releases/",
  "/architecture.html",
  "/local-ai-workspaces.html",
  "/scaling-memory.html",
  "/installation.html",
  "/cli.html",
  "/integration.html",
  "/premium.html",
  "/pilot.html",
  "/app.html",
  "/assets/contextlattice-offline.html",
  "/frontier-t5-policy-laboratory.html",
  "/wiki.html",
  "/roadmap.html",
  "/updates.html",
  "/troubleshooting.html",
  "/contact.html",
];
const routes = process.env.PUBLIC_SITE_AUDIT_ROUTES
  ? process.env.PUBLIC_SITE_AUDIT_ROUTES
    .split(",")
    .map((route) => route.trim())
    .filter(Boolean)
  : defaultRoutes;
const profiles = [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "compact-desktop", width: 1024, height: 900 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "mobile", width: 390, height: 844 },
];

function routeName(route) {
  return route === "/"
    ? "home"
    : route.replace(/^\/|\/$|\.html$/g, "").replaceAll("/", "-");
}

async function auditReleaseHistory(page, prefix, failures) {
  const field = page.locator("#release-query");
  const cards = page.locator(".update-card:visible");
  const all = await cards.count();
  if (!(await field.isVisible())) {
    failures.push(`${prefix}: release search missing`);
    return;
  }
  // The 5.0.2 notes also discuss 5.0.1. A version search must find only the heading.
  for (const version of ["v5.2.0", "5.1.2", "5.0.1"]) {
    await field.fill(version);
    const labels = await cards.locator(".update-meta").allInnerTexts();
    const tag = labels[0]?.toLowerCase().match(/\bv(\d+\.\d+\.\d+)\b/)?.[1];
    if (labels.length !== 1 || tag !== version.replace(/^v/, "")) {
      failures.push(`${prefix}: wrong release for ${version}`);
    }
  }
  await field.fill("nonexistent-version-99999");
  if (await cards.count() || !(await page.locator("#release-count").innerText()).includes("No matches")) {
    failures.push(`${prefix}: expected an empty release search`);
  }
  await page.locator("#release-reset").click();
  if (await cards.count() !== all || !(await field.evaluate(element => element === document.activeElement))) {
    failures.push(`${prefix}: clearing did not restore the release history and focus`);
  }
}

async function auditInstallerComparison(page, prefix, failures) {
  const input = page.locator("#release-file");
  const result = page.locator("#release-result");
  if (!(await input.isVisible())) {
    failures.push(`${prefix}: installer comparison unavailable`);
    return;
  }
  const file = { name: "sample.dmg", mimeType: "application/octet-stream", buffer: Buffer.from("short") };
  await input.setInputFiles(file);
  if (await result.getAttribute("data-state") !== "size") failures.push(`${prefix}: wrong size accepted`);
  // A same-size in-memory test file exercises the real Web Crypto path without a network request.
  const row = page.locator(".release-files li").first();
  const original = await row.locator("a").getAttribute("href");
  const size = Number(await row.getAttribute("data-bytes"));
  if (!(size > 0 && size <= 16_000_000)) {
    failures.push(`${prefix}: expected size is out of bounds`);
    return;
  }
  await input.setInputFiles({ ...file, name: original.split("/").pop(), buffer: Buffer.alloc(size) });
  await page.waitForFunction(() => document.querySelector("#release-result").dataset.state !== "busy");
  if (await result.getAttribute("data-state") !== "different") {
    failures.push(`${prefix}: a same-size file with different bytes must fail`);
  }
  await page.locator("#release-clear").click();
  if (await result.textContent() || await input.inputValue() || !(await input.evaluate(el => el === document.activeElement))) {
    failures.push(`${prefix}: clearing must discard the file and result and restore focus`);
  }
}

async function auditCorrection(page, prefix, failures) {
  const saved = await page.locator("#label-0").textContent();
  const comparison = await page.locator("#label-1").textContent();
  const before = "Decision: pause archive publication pending review.";
  const after = "Decision: cancel archive publication and keep the archive private.";
  const next = page.locator("#correct");
  const download = page.locator("#export");
  const commands = await page.locator(".command").allTextContents();
  const sample = (project, note) => {
    const count = note ? 1 : 0;
    const citation = project + " / notes/archive.md / topic_rollups / example";
    const proof = {
      status: "supported", temporal_state: "current", opposition: [], missing_proof: [],
      support_omitted: 0, opposition_omitted: 0, missing_proof_omitted: 0,
      support: [{ kind: "decision", ref_id: citation, excerpt: note }],
    };
    return {
      schema_id: "agent_packet.v1", version: 1, ok: true, surface: "synthesis_pack_v2",
      project, query: "What is the archive publication decision?", topic_path: "",
      evidence: note ? [{ kind: "decision", text: note, rank: 1, citation, proof }] : [],
      uncertainty: { source_complete: true, status: note ? "grounded" : "insufficient_evidence" },
      decision_gate: { decision: note ? "verify" : "abstain", refusal: !note, contradiction_count: 0, claim_support_rate: count },
      provenance: {
        sources: ["topic_rollups"], source_count: 1, citation_count: count,
        proof_claim_candidates: count, proof_claims_returned: count, proof_claims_omitted: 0,
      },
      continuation: { pending_sources: [], status: "succeeded", result_state: note ? "ready" : "empty" },
      format_contract: {
        schema_id: "agent_packet.v1", contract_valid: true, truncated: false,
        validation: { status: "passed", errors: [] },
      },
      token_impact: { project, selected_evidence_count: count, returned_source_count: count, omitted_high_value_count: 0 },
      token_budget: { within_hard_limit: true, query_shortened: false },
    };
  };
  const compare = async (decision, control, expected) => {
    await page.locator("#input-0").fill(JSON.stringify(decision));
    await page.locator("#input-1").fill(JSON.stringify(control));
    await page.locator("#check").click();
    if (await download.isVisible() !== expected) failures.push(`${prefix}: unexpected correction result`);
  };
  const empty = sample(comparison, null);
  if (await next.isVisible()) failures.push(`${prefix}: correction offered without a first pair`);
  await compare(sample(saved, before), empty, true);
  await next.click();
  const updated = await page.locator(".command").allTextContents();
  if (updated[0] !== commands[0].replace(before, after) || updated[1] !== commands[1] ||
      updated[2] !== commands[2] || await page.locator("textarea").evaluateAll(inputs => inputs.some(el => el.value)) ||
      await page.locator("#names").isVisible() || await download.isVisible() ||
      !(await page.locator("#steps-title").evaluate(el => el === document.activeElement))) {
    failures.push(`${prefix}: could not keep the projects and discard the first pair for the correction`);
  }
  await compare(sample(saved, before), empty, false);
  await compare({ ...sample(saved, after), prompt: before }, empty, false);
  await compare(sample(saved, after), sample(comparison, after), false);
  await compare(sample(saved, after), empty, true);
  if (await next.isVisible()) failures.push(`${prefix}: correction offered repeatedly`);
  await page.locator("#again").click();
  if (await download.isVisible() || await page.locator("#report").textContent() ||
      await page.locator("#cmd-1").textContent() !== commands[0]) {
    failures.push(`${prefix}: returning to the first check left a stale result`);
  }
}

async function auditHandoff(page, prefix, failures) {
  const trial = page.locator('.hero-actions a[href="#handoff"]');
  const controls = page.locator('#handoff input[type="radio"]');
  if (await page.locator('#handoff a[href="app.html#review"]').count() !== 1) {
    failures.push(`${prefix}: the handoff example is missing its review link`);
  }
  if (await trial.count() !== 1 || await controls.count() !== 3) {
    failures.push(`${prefix}: missing handoff preview or history controls`);
    return;
  }
  await trial.click();
  const clearHeader = await page.evaluate(() => {
    const header = document.querySelector(".site-header");
    const offset = getComputedStyle(header).position === "sticky" ? header.getBoundingClientRect().bottom : 0;
    return document.querySelector("#handoff-title").getBoundingClientRect().top >= offset;
  });
  if (!clearHeader) failures.push(`${prefix}: navigation obscures the handoff question`);

  await controls.first().focus();
  for (const [index, scenario] of ["blocker", "decision", "empty"].entries()) {
    if (index) await page.keyboard.press("ArrowRight");
    const selected = page.locator('#handoff input:checked');
    const panel = page.locator("#handoff article:visible");
    if (await panel.count() !== 1 || await selected.count() !== 1
      || await selected.getAttribute("aria-controls") !== `result-${scenario}`
      || await panel.getAttribute("id") !== `result-${scenario}`) {
      failures.push(`${prefix}: keyboard selection for ${scenario} did not show its result`);
      continue;
    }
    const empty = scenario === "empty";
    const excerpts = await panel.locator(".handoff-source pre code").count();
    const sources = await panel.locator(".handoff-source small code").count();
    const action = await panel.locator(".handoff-action .section-index").textContent();
    if (excerpts !== (empty ? 0 : 1) || sources !== excerpts || !action.endsWith(empty ? "Abstain" : "Verify")) {
      failures.push(`${prefix}: ${scenario} has inconsistent evidence or action`);
    }
    const overflow = await panel.evaluate((node) => node.scrollWidth > node.clientWidth + 1);
    if (overflow) failures.push(`${prefix}: ${scenario} overflows`);
  }
  await page.locator('label[for="history-blocker"]').click();
  if (!await controls.first().isChecked()) failures.push(`${prefix}: pointer selection failed`);

  const commands = await page.locator("#first-handoff [data-copy-id]").evaluateAll((buttons) =>
    buttons.map((button) => document.getElementById(button.dataset.copyId)?.textContent || ""),
  );
  if (commands.length !== 2 || !commands[0].startsWith("contextlattice remember ")
    || !commands[0].includes("--file notes/archive.md") || !commands[1].startsWith("contextlattice context ")
    || !commands.every((line) => line.includes("--project handoff-demo"))) {
    failures.push(`${prefix}: the handoff commands must write and recall the same demo note`);
  }
}

async function auditSelectedNotes(page, prefix, failures) {
  const field = (id) => page.locator("#" + id);
  const digest = (v) => createHash("sha256").update(v).digest("hex");
  const file = "Pier.md", project = "harbor", text = "Parcel 1048 is on hold.";
  const selection = digest(JSON.stringify(["contextlattice.notes.v1", project, file]));
  const review = (start, content) => ({
    schema_id: "contextlattice.notes.v1", mode: "ask", project, query: "parcel 1048",
    selection_sha256: selection, snapshot_sha256: digest(JSON.stringify([selection, digest(content)])),
    observed_at: "2026-12-01T10:00:00Z", source_count: 1, bytes_read: Buffer.byteLength(content),
    passages: 1, omitted_passages: 0, query_terms: 2, matched_passages: 1, omitted_matches: 0, result: "review",
    evidence: [{
      file, text, citation: file + ":" + start, line_start: start, line_end: start,
      matched_terms: 2, sha256: digest(content),
    }],
  });
  const paste = async (button, value) => {
    await field(button).click();
    await field("paste").fill(JSON.stringify(value));
    await field("read").click();
  };
  const earlier = text + "\n", current = "\n" + earlier;
  await paste("open", review(2, current));
  await paste("compare", { ...review(1, earlier), selection_sha256: "a".repeat(64) });
  if (!await field("import-error").isVisible()) {
    failures.push(`${prefix}: notes from different selections compared`);
    return;
  }
  await page.keyboard.press("Escape");
  await paste("compare", review(1, earlier));
  if (await page.locator(".marker").textContent() !== "Lines moved" ||
      !(await field("evidence").innerText()).includes("Pier.md:1")) {
    failures.push(`${prefix}: changed line range lost the earlier path`);
  }
  const check = page.locator(".current .original");
  await check.locator("summary").click();
  for (const [content, result] of [[earlier, "modified"], [current, "matched"]]) {
    await check.locator("input").setInputFiles({ name: file, mimeType: "text/markdown", buffer: Buffer.from(content) });
    await page.locator(`.current .original[data-outcome="${result}"]`).waitFor();
    if (await field("preview").isDisabled() !== (result === "modified")) {
      failures.push(`${prefix}: unexpected export state for ${result} note`);
    }
  }
  await field("preview").click();
  const brief = await field("brief").inputValue();
  if (!brief.includes(digest(current)) || brief.includes(digest(earlier)) ||
      !brief.includes("File digest and cited lines match")) {
    failures.push(`${prefix}: expected only the checked current note in the brief`);
  }
  await page.keyboard.press("Escape");
  await field("reset").click();
  if ((await field("evidence").textContent()).includes(text) || await field("brief").inputValue()) {
    failures.push(`${prefix}: note data remained after reset`);
  }

  // Only one source contributed a quote. The other can acquire a correction
  // while the cited lines still match. Recheck both before relying on it.
  const other = "Station.md", original = "Evening forecast.", correction = "Cancel parcel 1048.";
  const both = digest(JSON.stringify(["contextlattice.notes.v1", project, file, other]));
  const paired = {
    ...review(2, current), selection_sha256: both, source_count: 2, passages: 2,
    bytes_read: Buffer.byteLength(current + original),
    snapshot_sha256: digest(JSON.stringify([both, digest(current), digest(original)])),
  };
  const source = (name, body) => ({ name, mimeType: "text/markdown", buffer: Buffer.from(body) });
  const all = (body) => [source(other, body), source(file, current)];
  const verify = async (files, outcome) => {
    await field("verify-files").setInputFiles(files);
    await page.locator(`#verify-set[data-outcome="${outcome}"]`).waitFor({ timeout: 4000 });
    if (await field("preview").isEnabled() !== (outcome === "matched")) {
      failures.push(`${prefix}: unexpected export state for selection ${outcome}`);
    }
  };
  await paste("open", paired);
  await verify([source(file, current)], "count");
  await verify(all(original), "matched");
  await field("preview").click();
  const result = await field("brief").inputValue();
  if (!result.includes("2 files · 1 excerpt") || result.includes(other)) {
    failures.push(`${prefix}: the selection check must report counts without uncited names`);
  }
  await page.keyboard.press("Escape");
  await verify(all(correction), "revision");
  await field("compare-checked").click();
  await field("ask").click();
  await field("finder").waitFor({ state: "hidden", timeout: 4000 });
  if (!(await field("evidence").innerText()).includes(correction)) {
    failures.push(`${prefix}: lost a new correction from an uncited file`);
  }
  await field("reset").click();
  await paste("open", { ...paired, bytes_read: paired.bytes_read + 1 });
  await verify(all(original), "different");
  await field("clear-selection-check").click();
  if (!await field("preview").isEnabled()) failures.push(`${prefix}: clear the check independently`);
  await field("reset").click();
}

async function auditNamedDecision(page, prefix, failures) {
  const field = (id) => page.locator("#" + id);
  const quotes = page.locator("#decision blockquote");
  await page.locator('[data-demo="detail"]').click();
  if (await quotes.count() !== 3 || !(await field("delta").innerText()).includes("Details changed") ||
      await field("preview").isVisible()) failures.push(prefix + " missing clarification or enabled a decision brief");
  await page.locator('[data-demo="change"]').click();
  const value = "Keep the archive private.";
  const context = {
    ok: true, schema_id: "agent_packet.v1", project: "sample", topic_path: "archive", query: "What changed?",
    agent_id: "reviewer", session_id: "session1",
    evidence: [{ citation: "notes.md", text: "Ask the owner." }],
    decision_gate: { decision: "verify", refusal: false, contradiction_count: 0 },
    continuation: { status: "succeeded", result_state: "ready", pending_sources: [], token: "" },
    uncertainty: { status: "grounded", source_complete: true },
  };
  const address = { project: "sample", topic_path: "archive", decision_id: "publication",
    agent_id: "reviewer", session_id: "session1", scope: "preview", source: "temporal_decision_context.v1" };
  const earlier = { ...address, status: "needs_source_check", as_of: "2026-09-07T18:00:00Z",
    receipt_version: 1, current_version: 1, recorded_value: value };
  const current = { ...address, status: "retracted", as_of: "2026-09-08T18:00:00Z", receipt_version: 2 };
  const open = async (button, decision, expectedError = false) => {
    await field(button).click();
    await field("paste").fill(JSON.stringify({ schema_id: "cli_scoped_recall.v1", context, named_decision: decision }));
    await field("read").click();
    if (expectedError) {
      await field("import-error").waitFor({ state: "visible", timeout: 3000 });
      await page.keyboard.press("Escape");
    } else await field("import-dialog").waitFor({ state: "hidden", timeout: 3000 });
  };
  await open("open", earlier);
  if (await quotes.count() !== 1 || await quotes.first().textContent() !== value || await field("preview").isVisible()) {
    failures.push(prefix + " failed to display the recorded decision separately");
  }
  await open("open", current);
  await open("compare", { ...earlier, scope: "another" }, true);
  await open("compare", earlier);
  if (await field("verdict").textContent() !== "Retracted" || await quotes.count() ||
      (await field("evidence").textContent()).includes(value) || await field("preview").isVisible()) {
    failures.push(prefix + " earlier decision survived the retraction");
  }
  await field("reset").click();
  if (await field("decision").count()) failures.push(prefix + " retained decision on reset");
}

async function auditLinkedNotes(page, prefix, failures) {
  const field = (id) => page.locator("#" + id);
  const panel = field("note-links");
  const pick = (name, text) => ({ name, mimeType: "text/markdown", buffer: Buffer.from(text) });
  await field("find").click();
  await field("note-files").setInputFiles([
    pick("Atlas.md", "History.\n\nReview the change.\nSee [[Log#Today|status]] and [[Log]].\n\n`[[Example]]`"),
    pick("Example.md", "Unrelated."),
    pick("Log.md", "# Before\n\nReady.\n\n# Today\n\nWait for the phone.\n\n~~~\nExcluded text\n~~~"),
  ]);
  await field("explore").click();
  await panel.locator("h3").waitFor();
  const step = panel.locator(".trail-step");
  if (await step.count() !== 1 || !(await step.first().innerText()).includes("Line 4 · 2 mentions")) {
    failures.push(`${prefix}: keep one reference with its first line, excluding code spans`);
  }
  await step.first().focus();
  await page.keyboard.press("Enter");
  if (await panel.locator("blockquote").innerText() !== "Wait for the phone." ||
      !(await panel.textContent()).includes("Log.md:7") || (await panel.textContent()).includes("Excluded text")) {
    failures.push(`${prefix}: a link must reach the correct section and citation`);
  }
  await step.first().click();
  if (!(await panel.locator("blockquote").innerText()).startsWith("Review the change.")) {
    failures.push(`${prefix}: a backlink must show the referring paragraph`);
  }
  await page.keyboard.press("Escape");
  if (await panel.textContent() || !(await field("explore").evaluate((button) => button === document.activeElement)) ||
      await field("file-list").locator("li").count() !== 3 || await field("note-query").inputValue()) {
    failures.push(`${prefix}: return to the same selection without a retained preview`);
  }
  await page.keyboard.press("Escape");
}

async function auditLocalSearch(page, prefix, failures) {
  const field = (id) => page.locator("#" + id);
  const useNote = async (text) => {
    await field("note-files").setInputFiles({
      name: "Log.md", mimeType: "text/markdown", buffer: Buffer.from("# Dispatch\n\n" + text + "\n"),
    });
    await field("ask").click();
    await field("finder").waitFor({ state: "hidden", timeout: 4000 });
  };
  await field("find").click();
  await field("note-query").fill("parcel 1048");
  await useNote("Release parcel 1048 after inspection.");
  if (!(await field("evidence").textContent()).includes("Log.md:3") ||
      !(await field("evidence").textContent()).includes("File and lines match")) {
    failures.push(`${prefix}: the selected note must cite its exact passage`);
  }
  await field("revise").click();
  await useNote("Hold parcel 1048. Review the weighbridge.");
  if (!(await field("delta").textContent()).includes("1 difference")) {
    failures.push(`${prefix}: changed notes must be compared with their prior version`);
  }
  await field("preview").click();
  const text = await field("brief").inputValue();
  if (text.includes("Release parcel") || !text.includes("Hold parcel") || !text.includes("Log.md:3")) {
    failures.push(`${prefix}: only the current revision belongs in the new brief`);
  }
  await page.keyboard.press("Escape");
  await field("reset").click();
  await field("find").click();
  if (await field("note-query").inputValue() || await field("file-list").textContent()) {
    failures.push(`${prefix}: a cleared search retained a file or question`);
  }
  await page.keyboard.press("Escape");
}

async function auditSavedSessions(page, prefix, failures) {
  const field = (name) => page.locator("#" + name);
  const digest = (s) => "sha256:" + createHash("sha256").update(s).digest("hex");
  const repo = digest(JSON.stringify({ repository_id: "example/harbor" }));
  const make = (n, step) => {
    const time = "2026-12-01T18:30:00.02000" + n + "Z";
    const event = { created_at: time, event_id: "evt_" + n, event_type: "writeback.completed" };
    const data = {
      schema_id: "continuity_zero.v1", version: 1, ok: true, decision: "ready",
      generated_at: time, project: "harbor", agent_id: "demo", harness: "codex", reasons: [],
      repository: {
        repository_digests: [repo], branch: "main", commit: String(n).repeat(40), local_path_transmitted: false,
      },
      session: {
        state: "selected", status: "active", session_id: "demo", packet_digest: digest("packet"), rollup_digest: digest("rollup"),
      },
      context_grant: { state: "not_requested" },
      checkpoint: { ...event, state: "present", event_digest: digest(time) },
      continuity: {
        objective: "Review the export", current_state: "", risks: [], next_move: step,
        delta: [{ ...event, summary: "Record " + n }],
      },
      safety: {
        advisory_only: true, automatic_model_execution: false, runner_dispatch: false, filesystem_mutation: false,
        local_path_returned: false, transport_performed: false,
      },
    };
    // ASCII fixture. Match the Go gateway's sorted object keys.
    const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ?
      Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
    const hash = digest(JSON.stringify(sorted(data)));
    return { ...data, manifest_digest: hash, manifest_id: "czero_" + hash.slice(7, 31),
      format_contract: { schema_id: data.schema_id, truncated: false, contract_valid: true,
        validation: { status: "passed", errors: [] } } };
  };
  const earlier = make(1, "Prepare one file.");
  const later = make(2, "Hold for approval.");
  const open = async (control, item, error = false) => {
    await field(control).click();
    await field("paste").fill(JSON.stringify(item));
    await field("read").click();
    if (error) await field("import-error").waitFor({ state: "visible", timeout: 3000 });
    else await field("import-dialog").waitFor({ state: "hidden", timeout: 3000 });
  };
  await open("open", later);
  await open("compare", earlier);
  const text = await field("evidence").innerText();
  if (!text.includes("Hold for approval.") || !text.includes("Prepare one file.") ||
      !(await field("delta").textContent()).includes("Revision") || await field("preview").isVisible()) {
    failures.push(prefix + " saved sessions did not preserve both steps and revisions");
  }
  await page.locator(".check-git summary").click();
  const form = page.locator(".check-git");
  await form.getByLabel("Owner/repository").fill("example/harbor");
  await form.getByLabel("Branch").fill("main");
  await form.getByLabel("Full commit").fill(later.repository.commit);
  await form.getByRole("button").click();
  await form.getByRole("status").filter({ hasText: "match the file" }).waitFor({ timeout: 3000 });
  await form.getByLabel("Branch").fill("draft");
  if (await form.getByRole("status").textContent()) failures.push(prefix + " retained the previous Git result");
  await open("open", { ...later, project: "elsewhere" }, true);
  await page.keyboard.press("Escape");
  if (!(await field("evidence").innerText()).includes("Hold for approval.")) {
    failures.push(prefix + " invalid import replaced a session");
  }
  await field("reset").click();
  if (await field("paste").inputValue() || (await field("evidence").textContent()).includes("Hold for approval.")) {
    failures.push(prefix + " failed to clear session contents");
  }
}

async function auditRepeatedPassages(page, prefix, failures) {
  const field = (id) => page.locator("#" + id);
  const release = "Release parcel 1048 after review.";
  const hold = "Keep parcel 1048 on hold.";
  const files = Array.from({ length: 9 }, (_, i) => ({
    name: "Copy-" + i + ".md", mimeType: "text/markdown",
    buffer: Buffer.from("# Harbor\n\n" + release + (i === 8 ? "\n\n" + hold : "")),
  }));
  await field("find").click();
  await field("note-query").fill("parcel 1048 release");
  await field("note-files").setInputFiles(files);
  await field("ask").click();
  await field("finder").waitFor({ state: "hidden", timeout: 4000 });
  const visible = await page.locator("#evidence .current blockquote:visible").allTextContents();
  if (visible.length !== 2 || visible[0] !== release || visible[1] !== hold) {
    failures.push(`${prefix}: copied passages crowded out different evidence`);
  }
  await page.locator("#evidence .repeated > summary").click();
  if (await page.locator("#evidence .current blockquote:visible").count() !== 6) {
    failures.push(`${prefix}: repeated citations should still be available`);
  }
  await field("preview").click();
  const brief = await field("brief").inputValue();
  if (brief.split(release).length !== 2 || !brief.includes(hold) ||
      !brief.includes("Copy-8.md:5") || brief.split("Same excerpt as").length !== 5) {
    failures.push(`${prefix}: the brief must quote once and link each repeated citation`);
  }
  await page.keyboard.press("Escape");
  await field("reset").click();
}

async function auditWrittenNote(page, prefix, failures) {
  const field = (id) => page.locator("#" + id);
  const first = "Release parcel 1048.";
  const correction = "Hold parcel 1048 until Thursday.";
  const note = "# Harbor\n\n" + correction + "\n\n<!-- Excluded paragraph -->";
  const search = async () => {
    await field("ask").click();
    await field("finder").waitFor({ state: "hidden", timeout: 4000 });
  };
  await field("write-now").click();
  await field("note-query").fill("parcel 1048");
  await field("note-text").fill(first);
  await page.keyboard.press("Escape");
  await field("keep-note").waitFor({ timeout: 2500 });
  await page.keyboard.press("Escape");
  if (await field("note-text").inputValue() !== first || !(await field("note-text").isVisible())) {
    failures.push(`${prefix}: a close request discarded the unsaved note`);
    return;
  }
  await search();
  await field("revise").click();
  if (await field("note-text").inputValue() !== first || await field("note-query").isEditable()) {
    failures.push(`${prefix}: editing should retain the note and lock the question`);
  }
  await field("note-text").fill(note);
  const [download] = await Promise.all([page.waitForEvent("download"), field("save-note").click()]);
  const bytes = [];
  for await (const chunk of await download.createReadStream()) bytes.push(chunk);
  await download.delete();
  if (download.suggestedFilename() !== "Decision.md" || !Buffer.concat(bytes).equals(Buffer.from(note))) {
    failures.push(`${prefix}: the Markdown download must preserve every byte`);
  }
  await search();
  const excerpts = await field("evidence").innerText();
  if (!excerpts.includes(first) || !excerpts.includes(correction) ||
      await page.locator(".original[data-outcome=written]").count() !== 2) {
    failures.push(`${prefix}: correctly label both typed revisions`);
  }
  await field("preview").click();
  const brief = await field("brief").inputValue();
  if (brief.includes(first) || brief.includes("Excluded paragraph") || !brief.includes(correction) ||
      !brief.includes(createHash("sha256").update(note).digest("hex")) || !brief.includes("Decision.md:3")) {
    failures.push(`${prefix}: incorrect passage or digest in the current brief`);
  }
  await page.keyboard.press("Escape");
  await field("reset").click();
  await field("find").click();
  if (await field("note-text").inputValue()) failures.push(`${prefix}: clear retained private text`);
  await page.keyboard.press("Escape");

  const selected = Buffer.concat(bytes);
  await field("write-now").click();
  await field("note-files").setInputFiles({ name: "Harbor.md", mimeType: "text/markdown", buffer: selected });
  await field("edit-copy").click();
  await page.locator('#finder[aria-busy="false"] #note-text:enabled').waitFor();
  if (await field("note-text").inputValue() !== note || await field("file-list").textContent()) {
    failures.push(`${prefix}: a reopened copy must replace the selection, not duplicate it`);
  }
  const revised = "Hold parcel 1048 until Friday.";
  const latest = note.replace(correction, revised);
  await field("note-query").fill("parcel 1048");
  await field("note-text").fill(latest);
  await field("first-change").click();
  const offset = await field("note-text").evaluate((el) => document.activeElement === el && el.selectionStart);
  if (offset !== latest.indexOf("Friday") || !(await field("edit-summary").textContent()).includes("line 3")) {
    failures.push(`${prefix}: first edit needs the right cursor and line`);
  }
  await search();
  const history = await field("evidence").innerText();
  if (!history.includes(correction) || !history.includes(revised) ||
      history.indexOf(revised) > history.indexOf(correction) ||
      await page.locator(".current .original[data-outcome=written]").count() !== 1 ||
      await page.locator(".original[data-outcome=matched]").count() !== 1) {
    failures.push(`${prefix}: distinguish the current edit from the selected original`);
  }
  await field("preview").click();
  const changedBrief = await field("brief").inputValue();
  if (!changedBrief.includes("Harbor.md:3") || !changedBrief.includes(revised) ||
      !changedBrief.includes(createHash("sha256").update(latest).digest("hex")) ||
      changedBrief.includes(correction) || changedBrief.includes("Excluded paragraph")) {
    failures.push(`${prefix}: expected only the edited passage and its current digest`);
  }
  await page.keyboard.press("Escape");
  await field("reset").click();
  await field("write-now").click();
  if (await field("note-text").inputValue() || await field("draft-filename").textContent() !== "Decision.md" ||
      await field("edit-details").isVisible()) failures.push(`${prefix}: the last copy survived reset`);
  await page.keyboard.press("Escape");
}

// Hold the interactive reader so we check the document a slow connection
// actually displays. The offline edition has inline scripts, so open that
// copy with scripts disabled instead.
async function auditFirstReview(page, prefix, failures) {
  const inline = new URL(page.url()).pathname.endsWith("/contextlattice-offline.html");
  const first = await page.context().browser().newPage({
    viewport: page.viewportSize(), javaScriptEnabled: !inline,
  });
  let resume;
  const ready = new Promise((resolve) => { resume = resolve; });
  const read = (tab) => tab.locator(".canvas").evaluate((panel) => {
    const rect = (id) => {
      const { y, height } = document.getElementById(id).getBoundingClientRect();
      return [Math.round(y + scrollY), Math.round(height)];
    };
    return JSON.stringify({
      example: Array.from(panel.querySelectorAll("h2, h3, blockquote, li, dt, dd, details p"), (el) => el.textContent),
      question: rect("question"), setup: rect("start"),
    });
  });
  try {
    if (!inline) {
      await first.route(/\/handoff-review\.js(?:\?|$)/, async (route) => {
        await ready;
        await route.continue();
      });
    }
    await first.goto(page.url(), { waitUntil: inline ? "load" : "commit" });
    await first.locator("#start").waitFor();
    const sources = first.locator("#evidence summary");
    if (!(await first.locator('#fallback a[href="#start"]').isVisible()) ||
        !(await first.locator("#evidence .current blockquote").isVisible()) ||
        await first.locator("#write-now:enabled, #find:enabled, #open:enabled, [data-demo]:enabled, #preview:enabled").count()) {
      failures.push(`${prefix}: expected a readable example with local setup and inactive actions before scripts`);
      return;
    }
    if (await read(first) !== await read(page)) {
      failures.push(`${prefix}: the example or setup position changed after starting the reader`);
    }
    if (!inline) {
      await sources.first().press("Enter");
      resume();
      await first.waitForLoadState("load");
      if (!(await sources.first().evaluate((el) => el.parentElement.open && document.activeElement === el)) ||
          !(await first.locator("#find").isEnabled())) {
        failures.push(`${prefix}: starting the reader lost the open source or keyboard focus`);
      }
    }
  } finally {
    resume();
    await first.close();
  }
}

async function auditHandoffReview(page, prefix, failures) {
  const field = (id) => page.locator("#" + id);
  if (!(await field("workbench").isVisible())) {
    failures.push(`${prefix}: the handoff example did not load`);
    return;
  }
  const firstExample = await field("evidence").innerText();
  await auditFirstReview(page, prefix, failures);
  const requests = [];
  const recordRequest = (request) => requests.push(request.method());
  page.on("request", recordRequest);
  try {
    for (const [mode, verdict] of [
      ["conflict", "Resolve the conflict"], ["empty", "Insufficient evidence"], ["change", "Verify first"],
    ]) {
      await page.locator(`[data-demo="${mode}"]`).click();
      if (await field("verdict").textContent() !== verdict ||
          await field("preview").isDisabled() !== (mode === "empty")) {
        failures.push(`${prefix}: incorrect review state for ${mode}`);
      }
    }
    if (await field("evidence").innerText() !== firstExample) {
      failures.push(`${prefix}: returning to the correction changed the example`);
    }
    const paste = async (button, project, text) => {
      await field(button).click();
      await field("paste").fill(JSON.stringify({
        schema_id: "agent_packet.v1", ok: true, project, query: "What changed?",
        decision_gate: { decision: "verify", refusal: false },
        uncertainty: { status: "partial_alignment", source_complete: true },
        evidence: [{ citation: "notes/archive.md", text }],
      }));
      await field("read").click();
    };
    await paste("open", "sample", "Current review");
    await paste("compare", "other-project", "Unrelated decision");
    if (!(await field("import-error").isVisible())) {
      failures.push(`${prefix}: comparison must stay within one project`);
      return;
    }
    await page.keyboard.press("Escape");
    await paste("compare", "sample", "Prior review");
    if (!(await field("delta").textContent()).includes("1 difference") ||
        !(await field("evidence").textContent()).includes("Prior review")) {
      failures.push(`${prefix}: missing the changed excerpt`);
    }
    await field("preview").click();
    const brief = await field("brief").inputValue();
    if (!brief.includes("notes/archive.md") || !brief.includes("Current review") || brief.includes("Prior review")) {
      failures.push(`${prefix}: expected only the cited current excerpt in the brief`);
    }
    await page.keyboard.press("Escape");
    await field("reset").click();
    if (await field("brief").inputValue() || await field("paste").inputValue() ||
        (await field("evidence").textContent()).includes("Current review")) {
      failures.push(`${prefix}: Clear files retained review text`);
    }
    await auditSelectedNotes(page, prefix, failures);
    await auditLocalSearch(page, prefix, failures);
    await auditLinkedNotes(page, prefix, failures);
    await auditNamedDecision(page, prefix, failures);
    await auditWrittenNote(page, prefix, failures);
    await auditRepeatedPassages(page, prefix, failures);
    await auditSavedSessions(page, prefix, failures);
    if (requests.length) failures.push(`${prefix}: unexpected network request during local review`);
  } finally {
    page.off("request", recordRequest);
  }
}

async function auditPlanComparison(page, prefix, failures) {
  const control = (id) => page.locator("#compare-" + id);
  const labels = page.locator("#compare-features strong");
  if (!(await page.locator("#plan-comparison").isVisible())) {
    failures.push(prefix + " plan comparison did not load");
    return;
  }
  await control("from").selectOption("team");
  await control("to").selectOption("operator");
  const summary = await control("summary").innerText();
  const cost = await control("cost").innerText();
  if (!summary.includes("4 fewer seats") || !summary.includes("2 features removed") ||
      !cost.includes("$200 more") || !cost.includes("$2,000 more") ||
      !(await labels.allTextContents()).slice(0, 2).includes("Shared decision reviews")) {
    failures.push(prefix + " missing seat, feature or price differences");
  }
  await control("swap").click();
  if (!(await control("cost").innerText()).includes("$200 less") ||
      await control("view").getAttribute("href") !== "#plan-team") {
    failures.push(prefix + " plan swap did not reverse the comparison");
  }
  await control("query").fill("local statistics");
  if (await labels.count()) failures.push(prefix + " unchanged preview listed as a difference");
  await control("reset").click();
  await control("query").fill("local statistics");
  if (await labels.count() !== 1 || await page.locator("#compare-features .is-preview").count() !== 2) {
    failures.push(prefix + " missing preview labels");
  }
  await control("query").fill("");
  await control("changes").check();
  await control("from").selectOption("free");
  await control("to").selectOption("starter");
}

async function auditPlanGuide(page, prefix, failures) {
  if (!await page.locator("#plan-guide").isVisible()) {
    failures.push(`${prefix}: the interactive plan guide is unavailable`);
    return;
  }
  const need = page.locator("#guide-need");
  const seats = page.locator("#guide-seats");
  // A single-operator plan cannot satisfy a shared workspace request.
  for (const [capability, count, plan] of [
    ["cli_workflows", "1", "free"],
    ["premium_artifact_downloads", "1", "starter"],
    ["shared_workspace_controls", "5", "team"],
    ["pro_analytics", "1", "team"],
    ["shared_workspace_controls", "6", "enterprise"],
    ["frontier_agent_fit_governance", "1", "operator"],
    ["frontier_agent_fit_governance", "2", "enterprise"],
    ["scim_token_management", "1", "enterprise"],
    ["shared_workspace_controls", "101", null],
    ["shared_workspace_controls", "1.5", null],
  ]) {
    await need.selectOption(capability);
    await seats.fill(count);
    const href = await page.locator("#guide-view").getAttribute("href");
    const mail = await page.locator("#guide-email").getAttribute("href");
    const expectedEmail = plan !== "free" && count !== "1.5";
    if (href !== (plan ? `#plan-${plan}` : "#plans") || expectedEmail !== Boolean(mail?.startsWith("mailto:"))) {
      failures.push(`${prefix}: plan or contact mismatch for ${capability} with ${count} seats`);
    }
    const clipped = await need.evaluate((select) => {
      const context = document.createElement("canvas").getContext("2d");
      context.font = getComputedStyle(select).font;
      return context.measureText(select.selectedOptions[0].text).width > select.clientWidth - 40;
    });
    if (clipped) failures.push(`${prefix}: selected plan option is clipped for ${capability}`);
  }
  const workload = page.locator("#guide-workload");
  const pilot = page.locator("#pilot");
  await need.selectOption("cli_workflows");
  await seats.fill("1");
  await workload.locator("summary").click();
  const projects = page.locator("#guide-projects");
  const keys = page.locator("#guide-keys");
  const bytes = page.locator("#guide-bytes");
  for (const [people, projectCount, keyCount, size, expected] of [
    ["1", "5", "3", "50,000", "starter"],
    ["1", "6", "3", "", "team"],
    ["1", "", "4", "", "team"],
    ["1", "", "", "50,001", "team"],
    ["1", "25", "10", "200000", "team"],
    ["1", "26", "", "", "operator"],
    ["1", "", "11", "", "operator"],
    ["1", "", "", "200001", "operator"],
    ["2", "26", "", "", "enterprise"],
    ["2", "", "101", "", null],
    ["1", "", "", "1.5", null],
  ]) {
    await seats.fill(people);
    await projects.fill(projectCount);
    await keys.fill(keyCount);
    await bytes.fill(size);
    const href = await page.locator("#guide-view").getAttribute("href");
    if (href !== (expected ? `#plan-${expected}` : "#plans") ||
        await page.locator("#guide-pilot").isVisible() !== Boolean(expected)) {
      failures.push(`${prefix}: workload recommendation mismatch for ${people}, ${projectCount}, ${keyCount}, ${size}`);
    }
  }
  if (await page.locator("#guide-email").getAttribute("href") ||
      await bytes.getAttribute("aria-invalid") !== "true") {
    failures.push(`${prefix}: invalid workload left a stale pilot action`);
  }
  await bytes.fill("177321");
  await page.locator("#guide-pilot").click();
  const brief = await pilot.locator("#pilot-text").inputValue();
  const links = [page.url(), await page.locator("#guide-email").getAttribute("href"),
    await pilot.locator("#pilot-inquiry").getAttribute("href")];
  if (!brief.includes("Team") || !brief.includes("200,000") ||
      [brief, ...links].some(value => !value || /177,?321/.test(decodeURIComponent(value)))) {
    failures.push(`${prefix}: pilot should export plan limits and keep estimates local`);
  }
  await pilot.locator("#pilot-close").click();
  await page.locator("#clear-workload").click();
  if (await page.locator("#guide-view").getAttribute("href") !== "#plan-free") {
    failures.push(`${prefix}: clearing hosted estimates did not restore local use`);
  }
  await workload.locator("summary").click();
  const period = page.locator("#plan-period");
  const toggle = period.locator("button[value=annual]");
  const teamPrice = page.locator("#plan-team .plan-price");
  await toggle.click();
  await page.reload({ waitUntil: "domcontentloaded" });
  await period.waitFor();
  const annualTotal = await teamPrice.getAttribute("data-annual");
  const selected = await page.locator("#plan-team .plan-cta").getAttribute("href");
  if (new URL(page.url()).searchParams.get("interval") !== "annual" ||
      await toggle.getAttribute("aria-pressed") !== "true" ||
      !(await teamPrice.innerText()).startsWith("$" + annualTotal) ||
      selected !== "app.html#account") {
    failures.push(`${prefix}: the annual selection lost its price or changed account help`);
  }
  await page.locator("#plan-team .plan-draft").click();
  if (await pilot.locator("#pilot-term").inputValue() !== "annual" ||
      !(await pilot.locator("#pilot-text").inputValue()).includes("premium.html?interval=annual#plan-team")) {
    failures.push(`${prefix}: annual pricing reverted when building the pilot`);
  }
  await pilot.locator("#pilot-term").selectOption("monthly");
  await pilot.locator("#pilot-close").click();
  if (new URL(page.url()).searchParams.has("interval") ||
      await toggle.getAttribute("aria-pressed") !== "false" ||
      await page.locator("#plan-team .plan-cta").getAttribute("href") !== "app.html#account") {
    failures.push(`${prefix}: changing the pilot back to monthly left a stale annual selection`);
  }
  await need.selectOption("shared_workspace_controls");
  await seats.fill("4");
  const open = page.locator("#guide-pilot");
  await open.focus();
  await page.keyboard.press("Enter");
  await pilot.waitFor({ state: "visible" });
  const count = pilot.locator("#pilot-count");
  const content = pilot.locator("#pilot-text");
  if (await count.inputValue() !== "4") failures.push(`${prefix}: guide lost workspace size`);
  await pilot.locator("#pilot-term").selectOption("annual");
  const body = await content.inputValue();
  const annual = await page.locator("#plan-team .plan-price").getAttribute("data-annual");
  const request = new URL(await pilot.locator("#pilot-inquiry").getAttribute("href"));
  const form = pilot.locator("#pilot-public");
  if (!(await form.isVisible()) ||
      await form.getAttribute("href") !== await page.locator("#plan-team .plan-request").getAttribute("href") ||
      !body.includes("Hosted checkout is paused")) {
    failures.push(`${prefix}: pilot lost the public plan link or hosted status`);
  }
  if (!body.includes("Team") || !body.includes("$" + annual + " per year") ||
      !body.includes("--project handoff-empty") || !body.includes("notes/archive.md") ||
      request.protocol !== "mailto:" || !request.searchParams.get("body")?.includes("Annual")) {
    failures.push(`${prefix}: pilot export or request is missing its terms`);
  }
  if (await pilot.evaluate(el => el.scrollWidth > el.clientWidth + 1)) {
    failures.push(`${prefix}: pilot sheet overflows the viewport`);
  }
  await count.fill("6");
  if (!(await pilot.locator("#pilot-download").isDisabled()) ||
      await content.inputValue() || await form.getAttribute("href") || await pilot.locator("#pilot-inquiry").getAttribute("href")) {
    failures.push(`${prefix}: pilot kept an invalid offer`);
  }
  await page.keyboard.press("Escape");
  if (!await open.evaluate(el => el === document.activeElement)) {
    failures.push(`${prefix}: closing a pilot did not restore keyboard focus`);
  }
  await page.locator("#plan-enterprise .plan-draft").click();
  if (await pilot.locator("#pilot-term").isVisible() || !/quote/.test(await content.inputValue())) {
    failures.push(`${prefix}: enterprise should use custom pricing`);
  }
  await pilot.locator("#pilot-close").click();
}

async function audit() {
  await mkdir(outputDir, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable });
  const captures = [];
  const failures = [];

  try {
    for (const profile of profiles) {
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        deviceScaleFactor: 1,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      const consoleErrors = [];
      const failedResources = [];
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text());
      });
      page.on("pageerror", (error) => consoleErrors.push(error.message));
      page.on("response", (response) => {
        if (response.status() >= 400) {
          failedResources.push(`${response.status()} ${response.url()}`);
        }
      });

      for (const route of routes) {
        consoleErrors.length = 0;
        failedResources.length = 0;
        const url = new URL(route, baseUrl).toString();
        const response = await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
        await page.evaluate(() => document.fonts.ready);

        let docsSearchResultCount = null;
        if (route.startsWith("/docs/")) {
          docsSearchResultCount = await page.evaluate(() => {
            const input = document.querySelector("#docs-search");
            const results = document.querySelector("#docs-search-results");
            if (!input || !results || !input.getClientRects().length) return -1;
            for (const [query, section] of [
              ["--preset export", "/docs/cli/#advanced-packets-and-traces"],
              ["local-lite Qdrant rollups", "/docs/concepts/#local-first-storage-posture"],
              ["HTTP 401", "/docs/troubleshooting/#http-returns-401"],
            ]) {
              input.value = query;
              input.dispatchEvent(new Event("input", { bubbles: true }));
              const first = results.querySelector("a[href]");
              if (!first || first.pathname + first.hash !== section) return -1;
            }
            input.value = "continuation";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            const count = results.querySelectorAll("a[href]").length;
            input.value = "";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            return count;
          });
        }

        const inspection = await page.evaluate(() => {
          const root = document.documentElement;
          const nav = document.querySelector('[aria-label="Primary"]');
          const images = [...document.images];
          const homeHeroField = document.querySelector(".signal-lattice.hero-art");
          const homeHeroBounds = homeHeroField?.getBoundingClientRect();
          const updateCards = [...document.querySelectorAll(".update-card")];
          const interactive = [
            ...document.querySelectorAll("a[href], button:not([disabled]), summary"),
          ];
          const headingMidWordBreaks = [
            ...document.querySelectorAll("h1, h2, h3"),
          ].flatMap((heading) => {
            const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
            const brokenWords = [];
            let node = walker.nextNode();
            while (node) {
              if (!node.parentElement?.closest(".heading-anchor")) {
                for (const match of node.data.matchAll(/[A-Za-z0-9][A-Za-z0-9_]+/g)) {
                  const range = document.createRange();
                  range.setStart(node, match.index);
                  range.setEnd(node, match.index + match[0].length);
                  const lineTops = new Set(
                    [...range.getClientRects()]
                      .filter((rect) => rect.width > 0 && rect.height > 0)
                      .map((rect) => Math.round(rect.top)),
                  );
                  if (lineTops.size > 1) brokenWords.push(match[0]);
                }
              }
              node = walker.nextNode();
            }
            if (!brokenWords.length) return [];
            return [{
              tag: heading.tagName.toLowerCase(),
              text: (heading.textContent || "").replace(/#$/, "").trim().slice(0, 120),
              words: [...new Set(brokenWords)],
            }];
          });
          return {
            title: document.title,
            h1Count: document.querySelectorAll("h1").length,
            navLinkCount: nav?.querySelectorAll("a[href]").length ?? 0,
            skipLinkCount: document.querySelectorAll('a[href="#main-content"]').length,
            width: root.clientWidth,
            scrollWidth: root.scrollWidth,
            height: root.scrollHeight,
            isDocs: document.body.classList.contains("docs-page"),
            isPricing: document.body.classList.contains("pricing-page"),
            docsSourceMetaCount: document.querySelectorAll('meta[name="doc-source"]').length,
            docsSearchInputCount: document.querySelectorAll("#docs-search").length,
            codeFrameCount: document.querySelectorAll(".code-frame").length,
            codeCopyButtonCount: document.querySelectorAll('.code-frame-label button[aria-label="Copy code block"]').length,
            pricingPlanCardCount: document.querySelectorAll(".plan-card").length,
            pricingPlanCtaCount: document.querySelectorAll(".plan-card .plan-cta").length,
            pricingPlanDisclosureCount: document.querySelectorAll(".plan-card details.plan-entitlements").length,
            pricingCapabilityRegisterCount: document.querySelectorAll("details.capability-register").length,
            pricingCapabilityRowCount: document.querySelectorAll(".capability-row").length,
            pricingLegacyTableCount: document.querySelectorAll(".lane-table").length,
            homeHeroLatticeCount: document.querySelectorAll(".signal-lattice.hero-art .hero-lattice").length,
            homeLegacySignalLineCount: document.querySelectorAll(".signal-line").length,
            homeHeroAspectRatio: homeHeroBounds?.height
              ? Number((homeHeroBounds.width / homeHeroBounds.height).toFixed(4))
              : null,
            updatesCardCount: updateCards.length,
            updatesDirectSummaryCount: updateCards
              .filter((card) => [...card.children].some((child) => child.tagName === "P"))
              .length,
            updatesItemlessCardCount: updateCards
              .filter((card) => card.querySelectorAll("li").length === 0)
              .length,
            pricingOverflowingTitles: [...document.querySelectorAll(".plan-title")]
              .filter((title) => title.scrollWidth > title.clientWidth).length,
            pricingMaxTitleLines: Math.max(
              0,
              ...[...document.querySelectorAll(".plan-title")].map((title) => {
                // A fractional CSS line height and its rounded layout box can
                // disagree even for one line. Count the rendered text rows.
                const range = document.createRange();
                range.selectNodeContents(title);
                const rows = [...range.getClientRects()]
                  .filter((rect) => rect.width > 0 && rect.height > 0)
                  .map((rect) => Math.round(rect.top));
                return new Set(rows).size;
              }),
            ),
            brokenImages: images
              .filter((image) => image.complete && image.naturalWidth === 0)
              .map((image) => image.getAttribute("src") || ""),
            unnamedInteractive: interactive
              .filter((element) => !(element.textContent || "").trim() && !element.getAttribute("aria-label"))
              .map((element) => element.outerHTML.slice(0, 120)),
            headingMidWordBreaks,
          };
        });

        const status = response?.status() ?? null;
        const screenshot = path.join(outputDir, `${profile.name}-${routeName(route)}.png`);
        await page.screenshot({ path: screenshot, fullPage: true });

        const prefix = `${profile.name} ${route}`;
        if (status === null || status >= 400) failures.push(`${prefix}: HTTP ${status}`);
        if (inspection.h1Count !== 1) failures.push(`${prefix}: expected one h1, got ${inspection.h1Count}`);
        if (inspection.navLinkCount > 5) {
          failures.push(`${prefix}: primary navigation has ${inspection.navLinkCount} links; maximum is 5`);
        }
        if (inspection.scrollWidth - inspection.width > 1) {
          failures.push(`${prefix}: horizontal overflow ${inspection.scrollWidth - inspection.width}px`);
        }
        if (route === "/" && inspection.skipLinkCount !== 1) {
          failures.push(`${prefix}: homepage must expose one skip link`);
        }
        if (route === "/") {
          if (inspection.homeHeroLatticeCount !== 1) {
            failures.push(`${prefix}: expected one restored hero lattice`);
          }
          if (inspection.homeLegacySignalLineCount !== 0) {
            failures.push(`${prefix}: legacy simplified signal lines remain`);
          }
          const targetHeroRatio = 340 / 210;
          if (
            inspection.homeHeroAspectRatio === null
            || Math.abs(inspection.homeHeroAspectRatio - targetHeroRatio) > 0.03
          ) {
            failures.push(
              `${prefix}: hero aspect ${inspection.homeHeroAspectRatio}; expected ${targetHeroRatio.toFixed(4)}`,
            );
          }
        }
        if (route.startsWith("/docs/")) {
          if (!inspection.isDocs) failures.push(`${prefix}: expected documentation shell`);
          if (inspection.docsSourceMetaCount !== 1) {
            failures.push(`${prefix}: expected one repository source marker`);
          }
          if (inspection.docsSearchInputCount !== 1 || docsSearchResultCount < 1) {
            failures.push(`${prefix}: documentation search did not return a result`);
          }
          if (inspection.codeFrameCount !== inspection.codeCopyButtonCount) {
            failures.push(
              `${prefix}: ${inspection.codeFrameCount} code frames but ${inspection.codeCopyButtonCount} copy controls`,
            );
          }
        }
        if (route === "/premium.html") {
          if (!inspection.isPricing) failures.push(`${prefix}: expected pricing shell`);
          if (inspection.pricingPlanCardCount !== 5) {
            failures.push(`${prefix}: expected 5 plan cards, got ${inspection.pricingPlanCardCount}`);
          }
          if (inspection.pricingPlanCtaCount !== inspection.pricingPlanCardCount) {
            failures.push(
              `${prefix}: ${inspection.pricingPlanCardCount} plan cards but ${inspection.pricingPlanCtaCount} plan actions`,
            );
          }
          if (inspection.pricingPlanDisclosureCount !== inspection.pricingPlanCardCount) {
            failures.push(
              `${prefix}: ${inspection.pricingPlanCardCount} plan cards but ${inspection.pricingPlanDisclosureCount} entitlement disclosures`,
            );
          }
          if (inspection.pricingCapabilityRegisterCount !== 1 || inspection.pricingCapabilityRowCount < 1) {
            failures.push(`${prefix}: generated capability register is incomplete`);
          }
          if (inspection.pricingLegacyTableCount !== 0) {
            failures.push(`${prefix}: legacy pricing table is still present`);
          }
          if (inspection.pricingOverflowingTitles > 0) {
            failures.push(`${prefix}: ${inspection.pricingOverflowingTitles} plan titles overflowed`);
          }
          if (inspection.pricingMaxTitleLines > 1) {
            failures.push(`${prefix}: plan title wrapped to ${inspection.pricingMaxTitleLines} lines`);
          }
        }
        if (route === "/updates.html") {
          if (inspection.updatesCardCount < 60) {
            failures.push(`${prefix}: expected the full update ledger`);
          }
          if (inspection.updatesDirectSummaryCount !== 0) {
            failures.push(
              `${prefix}: ${inspection.updatesDirectSummaryCount} verbose card summaries remain`,
            );
          }
          if (inspection.updatesItemlessCardCount !== 0) {
            failures.push(
              `${prefix}: ${inspection.updatesItemlessCardCount} cards have no itemized change line`,
            );
          }
        }
        if (inspection.brokenImages.length) {
          failures.push(`${prefix}: broken images ${inspection.brokenImages.join(", ")}`);
        }
        if (inspection.unnamedInteractive.length) {
          failures.push(`${prefix}: unnamed controls ${inspection.unnamedInteractive.join(", ")}`);
        }
        if (inspection.headingMidWordBreaks.length) {
          failures.push(
            `${prefix}: headings split inside words ${JSON.stringify(inspection.headingMidWordBreaks)}`,
          );
        }
        if (failedResources.length) {
          failures.push(`${prefix}: failed resources ${[...new Set(failedResources)].join(" | ")}`);
        }
        if (consoleErrors.length) {
          failures.push(`${prefix}: browser errors ${consoleErrors.join(" | ")}`);
        }

        if (route === "/updates.html") await auditReleaseHistory(page, prefix, failures);
        if (route === "/installation.html") await auditInstallerComparison(page, prefix, failures);
        if (route === "/") await auditHandoff(page, prefix, failures);
        if (route === "/pilot.html") {
          const run = page.locator("#check");
          await page.locator("#input-0").fill("{}");
          await page.locator("#input-1").fill("null");
          await run.click();
          if (await page.locator('textarea[aria-invalid="true"]').count() !== 2 ||
              await page.locator("#export").isVisible()) {
            failures.push(`${prefix}: invalid replies offered a result`);
          }
          await page.locator("#reset").click();
          await page.locator("#names").click();
          const label = await page.locator("#label-0").innerText();
          if (!/^handoff-demo-[a-f0-9]{8}$/.test(label) ||
              !(await page.locator("#cmd-2").innerText()).includes(label) ||
              await page.locator("#input-0").inputValue() ||
              await page.locator("#report").textContent()) {
            failures.push(`${prefix}: unable to start a fresh trial`);
          }
          await auditCorrection(page, prefix, failures);
        }
        if (route === "/app.html") {
          const download = page.locator('a[download="ContextLattice.html"]');
          if (!(await download.isVisible()) || await download.getAttribute("href") !== "assets/contextlattice-offline.html") {
            failures.push(`${prefix}: offline app download missing`);
          }
          await auditHandoffReview(page, prefix, failures);
        }
        if (route === "/assets/contextlattice-offline.html") {
          if (await page.locator('a:not([href^="#"])').count()) {
            failures.push(`${prefix}: offline app includes outbound navigation`);
          }
          await auditHandoffReview(page, prefix, failures);
        }
        if (route === "/premium.html") {
          await auditPlanGuide(page, prefix, failures);
          await auditPlanComparison(page, prefix, failures);
        }
        captures.push({
          route,
          profile,
          status,
          docsSearchResultCount,
          failedResources: [...new Set(failedResources)],
          screenshot: path.relative(process.cwd(), screenshot),
          ...inspection,
        });
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }

  const manifest = {
    schemaId: "contextlattice_public_site_visual_audit.v1",
    generatedAt: new Date().toISOString(),
    baseUrl,
    routes,
    captures,
    failures,
    ok: failures.length === 0,
  };
  await writeFile(path.join(outputDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify(manifest, null, 2));
  if (failures.length) process.exitCode = 1;
}

audit().catch((error) => {
  console.error(error);
  process.exit(1);
});
