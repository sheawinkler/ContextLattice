import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import FirstHandoff from "../components/FirstHandoff";
import {
  checkedDecisionBrief, exampleNote, findCitedDecision, matchesCurrentNote, memoryId, noteIssue,
  terminalCheck, terminalWrite, writeReceipt,
} from "../lib/firstHandoff";
import { packetFailure, questionIssue, topicIssue } from "../lib/packetQuestion";
import { POST as packetPost } from "../app/api/memory/agent-packet/route";
import { AgentPacketView, AgentPacketWorkbench } from "../components/AgentPacketWorkbench";
import { packetHandoff, reviewPacket } from "../lib/packetReview";

const readyPacket = {
  ok: true,
  project: "atlas",
  query: "Is this release ready?",
  schema_id: "agent_packet.v1",
  decision_gate: { decision: "act", refusal: false },
  uncertainty: { status: "grounded", source_complete: true },
  token_budget: { actual_tokens: 720, within_hard_limit: true },
  token_impact: { net_token_delta: 1280 },
  evidence: [{ text: "Release test passed.", citation: "release-proof.json", relevance: 0.92 }],
  next_actions: [{ label: "Inspect proof", command: "cat release-proof.json", reason: "Verify locally." }],
};

test("a complete cited response makes the suggested command available for manual copy", () => {
  const html = renderToStaticMarkup(<AgentPacketWorkbench initialPacket={readyPacket} />);
  assert.match(html, /Project memory/);
  assert.match(html, /What does the evidence show\?/);
  assert.match(html, /cl-gate--act/);
  assert.match(html, /Release test passed/);
  assert.match(html, /Copy, never auto-run/);
  assert.match(html, /aria-label="Copy command 1"/);
  assert.doesNotMatch(html, /Execute/);
});

test("a verify response keeps the source visible and withholds its command", () => {
  const html = renderToStaticMarkup(<AgentPacketWorkbench initialPacket={{
    ...readyPacket, decision_gate: { decision: "verify" },
    uncertainty: { status: "partial_alignment", reasons: ["Check the corrected date."] },
  }} />);
  assert.match(html, /cl-gate--verify/);
  assert.match(html, /Release test passed/);
  assert.match(html, /Check the corrected date/);
  assert.match(html, /Preview handoff/);
  assert.doesNotMatch(html, /Copy command 1|cat release-proof|Inspect proof/);
});

test("incomplete, refused and contradictory packets cannot offer a command", () => {
  for (const change of [
    { decision_gate: { decision: "act", refusal: true } },
    { decision_gate: { decision: "act", refusal: false, contradiction_count: 1 } },
    { decision_gate: { decision: "act", refusal: false, missing_proof_count: 1 } },
    { decision_gate: { decision: "later" } },
    { decision_gate: null },
    { uncertainty: null },
    { uncertainty: { status: "grounded", source_complete: false } },
    { uncertainty: { status: "partial_alignment", source_complete: true } },
    { token_budget: { within_hard_limit: true, query_shortened: true } },
    { token_budget: { within_hard_limit: false } },
    { continuation: { status: "running" } },
    { continuation: { status: "succeeded", result_state: "empty" } },
    { continuation: { pending_sources: ["qdrant"] } },
    { evidence: [] },
    { evidence: [{ text: "Uncited" }] },
    { evidence: [{ citation: "notes.md" }] },
    { evidence: [{ ...readyPacket.evidence[0], proof: { status: "contested" } }] },
    { evidence: [{ ...readyPacket.evidence[0], proof: { missing_proof: ["independent review"] } }] },
    { provenance: { proof_claims_omitted: 1 } },
    { evidence: Array(9).fill(readyPacket.evidence[0]) },
  ]) {
    const value = { ...readyPacket, ...change };
    const review = reviewPacket(value);
    assert.notEqual(review.decision, "act");
    assert.deepEqual(review.actions, []);
    const html = renderToStaticMarkup(<AgentPacketView packet={value} />);
    assert.doesNotMatch(html, /cat release-proof|Copy command 1|cl-gate--act/);
  }
});

test("copied notes retain the review boundary, citations, gaps and opposing records", () => {
  const review = reviewPacket({
    ...readyPacket,
    prompt: "internal prompt", session_id: "private-session",
    continuation: { token: "private-token" },
    evidence: [{
      ...readyPacket.evidence[0],
      text: "first line\nSecond line",
      proof: { status: "contested", opposition: [
        { ref_id: "notes/opposing.md", status: "current" },
        { ref_id: "notes/earlier.md", historical: true },
      ], missing_proof: ["owner review"], support_omitted: 2 },
    }, readyPacket.evidence[0]],
  });
  assert.equal(review.sources, 1);
  assert.equal(review.decision, "verify");
  const note = packetHandoff(review);
  for (const text of ["Verification required", "first line\\nSecond line", "notes/opposing.md", "Earlier opposition",
    "notes/earlier.md", "release-proof.json", "owner review", "source details were omitted"]) {
    assert.ok(note.includes(text), text);
  }
  assert.doesNotMatch(note, /private-token|private-session|internal prompt|cat release-proof|Inspect proof/);
});

test("the preview never mixes projects or promotes uncited or refused work", () => {
  const otherProject = { ...readyPacket, evidence: [{ ...readyPacket.evidence[0], project: "another" }] };
  assert.doesNotMatch(renderToStaticMarkup(<AgentPacketView packet={otherProject} />), /Release test|Preview handoff/);
  for (const packet of [
    otherProject, { ...readyPacket, evidence: [{ text: "Uncited" }] },
    { ...readyPacket, decision_gate: { decision: "abstain" } },
    { ...readyPacket, decision_gate: { decision: "act", refusal: true } },
    { ...readyPacket, evidence: [] }, null,
  ]) assert.equal(packetHandoff(reviewPacket(packet)), "");
});

test("time limits, additional sources and withheld detail stay visible during transfer", () => {
  const packet = {
    ...readyPacket,
    evidence: [{ ...readyPacket.evidence[0], proof: {
      status: "supported", temporal_state: "superseded", support: [
        { ref_id: "release-proof.json" }, { ref_id: "another.md", detail_omitted: true },
      ],
    } }],
  };
  const review = reviewPacket(packet);
  assert.equal(review.sources, 2);
  assert.equal(review.decision, "verify");
  const html = renderToStaticMarkup(<AgentPacketView packet={packet} />);
  for (const text of ["superseded", "another.md", "Some source details were omitted."]) {
    assert.ok(html.includes(text));
    assert.ok(packetHandoff(review).includes(text));
  }
  assert.equal(reviewPacket({
    ...readyPacket, evidence: [{ ...readyPacket.evidence[0], proof: { detail_omitted: true } }],
  }).decision, "verify");
  for (const role of ["support", "opposition"]) {
    const foreign = {
      ...readyPacket, evidence: [{ ...readyPacket.evidence[0], proof: { [role]: [{ project: "other" }] } }],
    };
    assert.equal(packetHandoff(reviewPacket(foreign)), "");
    assert.doesNotMatch(renderToStaticMarkup(<AgentPacketView packet={foreign} />), /Release test/);
  }
});

test("missing token counts remain unknown and zero is measured", () => {
  const unknown = renderToStaticMarkup(<AgentPacketView packet={{}} />);
  assert.equal(unknown.match(/<dd>Unknown<\/dd>/g)?.length, 2);
  const zero = renderToStaticMarkup(<AgentPacketView packet={{ ...readyPacket, token_impact: { net_token_delta: 0 } }} />);
  assert.match(zero, /Net token change<\/dt><dd>0<\/dd>/);
});

test("question validation uses the same UTF-8 limits as the packet endpoint", () => {
  assert.equal(questionIssue("界".repeat(40), "🌐".repeat(400)), "");
  assert.match(questionIssue("界".repeat(41), "ready"), /120 UTF-8/);
  assert.match(questionIssue("demo", "🌐".repeat(401)), /1,600 UTF-8/);
  assert.match(questionIssue(" __ALL__ ", "ready"), /single project/);
  assert.match(questionIssue("demo", "  "), /question/);
  assert.match(packetFailure("query_shortened"), /Shorten/);
  assert.doesNotMatch(packetFailure("untrusted detail"), /untrusted/);
});

test("an explicit refusal overrides a superficially favorable gate", () => {
  const html = renderToStaticMarkup(<AgentPacketWorkbench initialPacket={{
    schema_id: "agent_packet.v1", decision_gate: { decision: "act", refusal: true },
  }} />);
  assert.match(html, /cl-gate--abstain/);
  assert.doesNotMatch(html, /cl-gate--act/);
});

test("first handoff is opt-in and keeps service checks and CLI fallback discoverable", () => {
  const html = renderToStaticMarkup(<FirstHandoff />);
  assert.match(html, /Will your next agent remember/);
  assert.match(html, /Save decision/);
  assert.match(html, /Check recall/);
  assert.match(html, /Check services/);
  assert.doesNotMatch(html, /Citation and saved note match|API key|Write confirmed|contextlattice write/);
  assert.match(renderToStaticMarkup(<FirstHandoff allowWriteKey />), /type="password"/);
  const keyOnly = renderToStaticMarkup(<FirstHandoff allowWriteKey requireWriteKey />);
  assert.match(keyOnly, /workspace key/);
  assert.match(keyOnly, /disabled=""[^>]*>Save decision/);
  assert.match(html, /disabled=""/);
});

test("an independent question must cite the exact project, file and full decision", () => {
  const { question, ...note } = exampleNote();
  const citation = note.projectName + " / " + note.fileName + " / topic_rollups / agent/checkpoints";
  const evidence = { text: note.content, citation };
  const packet = {
    ok: true, schema_id: "agent_packet.v1", project: note.projectName, query: question,
    evidence: [evidence], decision_gate: { decision: "verify" },
  };
  assert.equal(noteIssue(note), "");
  assert.ok(!question.includes(note.content) && !question.includes(note.fileName));
  assert.deepEqual(findCitedDecision(packet, note, question), { ...evidence, decision: "verify" });
  for (const override of [
    { ok: false }, { schema_id: "unknown" }, { project: "wrong" }, { query: "stale" },
    { token_budget: { query_shortened: true } }, { decision_gate: {} }, { evidence: [] },
    { evidence: [{ ...evidence, citation: note.projectName + " / " + note.fileName + ".bak" }] },
    { evidence: [{ ...evidence, text: note.content.slice(0, -1) }] },
    { evidence: [{ ...evidence, project: "other" }] },
    { evidence: [{ ...evidence, file: "other" }] },
  ]) assert.equal(findCitedDecision({ ...packet, ...override }, note, question), null);
  assert.equal(findCitedDecision({
    ...packet, decision_gate: { decision: "act", refusal: true },
  }, note, question)?.decision, "abstain");
});

test("a matching note cannot override the evidence checks in Console", () => {
  const note = { projectName: "atlas", fileName: "decision.md", content: "The editor will review the draft." };
  const row = { project: note.projectName, file: note.fileName, text: note.content, citation: "atlas / decision.md" };
  const packet = { ...readyPacket, evidence: [row] };
  const cases = [
    [packet, "act"],
    [{ ...packet, uncertainty: { status: "grounded", source_complete: false } }, "verify"],
    [{ ...packet, continuation: { status: "running" } }, "verify"],
    [{ ...packet, evidence: [{ ...row, proof: { temporal_state: "superseded" } }] }, "verify"],
    [{ ...packet, evidence: [{ ...row, proof: { status: "contested" } }] }, "verify"],
    [{ ...packet, uncertainty: { status: "low_intent_alignment" } }, "abstain"],
    [{ ...packet, evidence: [row, { ...row, project: "other" }] }, "abstain"],
  ] as const;
  for (const [evidence, expected] of cases) {
    assert.equal(reviewPacket(evidence).decision, expected);
    assert.equal(findCitedDecision(evidence, note, packet.query)?.decision, expected);
  }
});

test("the first brief carries only the checked note, with limits and no authority to act", () => {
  const note = { projectName: "atlas", fileName: "decision.md", content: 'Review "Beta"\nbefore publication.' };
  const receipt = { eventId: "event-private", hash: "hash-private" };
  const memory = { project: "atlas", file: note.fileName, content: note.content, event_id: receipt.eventId, content_hash: receipt.hash };
  const raw = { memory, memory_id: memoryId(note) };
  const row = { text: note.content, citation: "atlas / decision.md / notes" };
  const packet = {
    ...readyPacket, evidence: [row, { text: "another-private-note", citation: "other.md" }],
    continuation: { status: "running", token: "private-continuation" },
    decision_gate: { ...readyPacket.decision_gate, contradiction_count: 1, reasons: ["private-details"] },
  };
  const now = new Date("2027-01-01T00:15:30Z");
  const text = checkedDecisionBrief(packet, note, packet.query, receipt, raw, now);
  for (const field of [JSON.stringify(note.content), note.projectName, note.fileName, packet.query,
    now.toISOString(), "Verification required", "Sources disagree", "other sources", "pending"]) {
    assert.ok(text.includes(field), field);
  }
  assert.doesNotMatch(text, /private|other\.md|cat release-proof|\nbefore publication/);
  for (const invalid of [null, {}, { eventId: "stale" }, { hash: "stale" }]) {
    assert.equal(checkedDecisionBrief(packet, note, packet.query, invalid, raw, now), "");
  }
  for (const invalid of [
    { ...packet, project: "elsewhere" },
    { ...packet, query: "different" },
    { ...packet, evidence: [row, { text: "uncited" }] },
    { ...packet, decision_gate: { decision: "abstain" } },
    { ...packet, evidence: [{ ...row, proof: { support: [{ project: "another" }] } }] },
  ]) assert.equal(checkedDecisionBrief(invalid, note, packet.query, receipt, raw, now), "");
  assert.equal(checkedDecisionBrief(packet, note, packet.query, receipt, { ...raw, error: "stale" }, now), "");
});

test("receipts and current records must agree even when two versions have the same text", () => {
  const note = exampleNote();
  const fields = { project: note.projectName, file: note.fileName, event_id: "event", content_hash: "value" };
  const receipt = writeReceipt({ ok: true, ...fields }, note);
  assert.ok(receipt);
  for (const override of [{ ok: false }, { file: "other" }, { project: "different" }, { error: "unknown" }]) {
    assert.equal(writeReceipt({ ok: true, ...fields, ...override }, note), null);
  }
  const memory = { ...fields, content: note.content + "\n" };
  const raw = { memory_id: memoryId(note), memory };
  assert.ok(matchesCurrentNote(raw, note, receipt));
  assert.ok(matchesCurrentNote(raw, note, null));
  assert.equal(matchesCurrentNote({ ...raw, error: "read failed" }, note, receipt), false);
  assert.equal(matchesCurrentNote({ ...raw, memory_id: "other" }, note, receipt), false);
  for (const override of [{ file: "other" }, { project: "another" }, { content: "changed" },
    { event_id: "a different write" }, { content_hash: "new digest" }]) {
    assert.equal(matchesCurrentNote({ ...raw, memory: { ...memory, ...override } }, note, receipt), false);
  }
});

test("the guided exercise rejects ambiguous ids and quotes local copy-only commands", () => {
  const note = exampleNote();
  for (const fileName of ["", "a::b", "a//b", "../c", "/absolute", "a/ b", "a/.", "a\\b", "界".repeat(61)]) {
    assert.ok(noteIssue({ ...note, fileName }), fileName);
  }
  for (const projectName of ["", "__ALL__", ".", "..", "dir/project", "a::b", "-f"]) {
    assert.ok(noteIssue({ ...note, projectName }), projectName);
  }
  assert.ok(noteIssue({ ...note, content: "界".repeat(121) }));
  assert.equal(terminalCheck("demo", "Where's the proof?"),
    "contextlattice context 'Where'\\''s the proof?' --project 'demo'");
  assert.equal(terminalCheck("demo", "--help"), "");
  assert.equal(terminalCheck("demo", "two\nlines"), "");
  assert.equal(terminalWrite({ ...note, content: "two\nlines" }), "");
  assert.match(terminalWrite(note), /^contextlattice write --project 'handoff-demo' --file 'notes\/hold-/);
});

const branch = "ship/配送";
const scopedRow = { ...readyPacket.evidence[0], project: readyPacket.project, topic_path: branch };
const scopedPacket = { ...readyPacket, topic_path: branch, evidence: [scopedRow] };

test("a selected topic requires a canonical path within the transport byte budget", () => {
  for (const path of ["", " ", ".", "../a", "a//b", "a\\b", "/a", "a/", "ship/../ops",
      "a/ b", "a /b", "a/./b", "a\nb", "bad\0id", "\ud800", "語".repeat(81), 12, null]) {
    assert.ok(topicIssue(path));
  }
  for (const path of ["work", "team 4/.versions", branch, "語".repeat(80), "💡".repeat(60)]) {
    assert.equal(topicIssue(path), "");
  }
});

test("the handoff names the selected topic and a more specific cited source", () => {
  const child = branch + "/east";
  const review = reviewPacket({ ...scopedPacket, evidence: [{ ...scopedRow, topic_path: child }] });
  assert.equal(review.decision, "act");
  assert.equal(review.topic, branch);
  assert.ok(packetHandoff(review).includes('Topic  "' + branch + '"'));
  assert.ok(packetHandoff(review).includes('Source topic  "' + child + '"'));
  assert.doesNotMatch(packetHandoff(reviewPacket(readyPacket)), /Topic  /);
  const limited = reviewPacket({ ...scopedPacket, provenance: { topic_exclusions: 2 } });
  assert.equal(limited.decision, "verify");
  assert.equal(limited.actions.length, 0);
  assert.match(packetHandoff(limited), /withheld/);
});

test("a topic echo alone cannot qualify its sources", () => {
  for (const change of [
    { topic_path: undefined }, { topic_path: branch + "-old" }, { project: undefined },
    { topic_path: "ship" }, { topic_path: "ship/orders" }, { project: "beta" },
    { topic_path: branch + "/../orders" }, { proof: { support: [{ topic_path: "ship/orders" }] } },
    { proof: { opposition: [{ project: "beta" }] } },
  ]) {
    const packet = { ...scopedPacket, evidence: [scopedRow, {
      ...scopedRow, citation: "atlas / lookalike / memory / " + branch, ...change,
    }] };
    const review = reviewPacket(packet);
    assert.equal(review.decision, "abstain");
    assert.deepEqual(review.rows, []);
    assert.deepEqual(review.actions, []);
    assert.equal(packetHandoff(review), "");
    const html = renderToStaticMarkup(<AgentPacketView packet={packet} />);
    assert.doesNotMatch(html, /lookalike|Release test passed|Copy command/);
    assert.match(html, /could not confirm/);
  }
});

test("the API preserves a chosen topic, never cuts it and checks the response before returning data", async (t) => {
  let reply: unknown = scopedPacket;
  const sent: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json(reply);
  });
  const ask = (path?: unknown) => packetPost(new Request("http://localhost/api/memory/agent-packet", {
    method: "POST", body: JSON.stringify({ project: readyPacket.project, query: readyPacket.query, topic_path: path }),
  }));
  for (const path of [" ", null, false, ["topic"], "not/../allowed", "語".repeat(81)]) {
    assert.equal((await ask(path)).status, 400);
  }
  assert.equal(sent.length, 0);
  const result = await ask(branch);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(sent[0].topic_path, branch);
  assert.deepEqual(await result.json(), scopedPacket);
  for (reply of [readyPacket, { ...scopedPacket, topic_path: "ship" }, { ...scopedPacket, evidence: readyPacket.evidence },
      { ...scopedPacket, evidence: [...scopedPacket.evidence, { ...scopedRow, topic_path: "ship/orders" }] }]) {
    const mismatch = await ask(branch);
    assert.equal(mismatch.status, 502);
    assert.deepEqual(await mismatch.json(), { ok: false, error: "topic_not_confirmed" });
  }
  reply = scopedPacket;
  assert.equal((await ask()).status, 502);
  reply = readyPacket;
  assert.equal((await ask()).status, 200);
  assert.equal(sent.at(-1)?.topic_path, "");
});

function passageRow(text: string, id: string) {
  const citation = "atlas / notes/decision.md / memory / planning";
  return {
    citation, text, project: "atlas", topic_path: "planning",
    proof: {
      status: "supported_with_limits", claim_id: id, temporal_state: "evidence_timestamp_only",
      support: [{ ref_id: citation, excerpt: text, memory_id: "a" }],
      opposition: [], missing_proof: ["owner approval"],
    },
  };
}

test("a cited passage keeps the order, words and match scores without repeating the handoff", () => {
  const full = "Review the build. Wait for approval.";
  const evidence = [
    { ...passageRow("Wait for approval.", "a"), relevance: 0.83 },
    passageRow("Earlier work.", "other"),
    { ...passageRow(full, "b"), relevance: 0.51 },
    passageRow("Review the build.", "c"),
  ];
  const packet = { ...readyPacket, evidence };
  const before = JSON.stringify(packet);
  const review = reviewPacket(packet);
  assert.equal(JSON.stringify(packet), before);
  assert.equal(review.decision, "verify");
  assert.equal(review.sources, 1);
  assert.equal(review.rows.length, 4);
  assert.deepEqual(review.passages.map((group) => group.row.text), [full, "Earlier work."]);
  assert.deepEqual(review.passages[0].matches.map((item) => [item.rank, item.relevance]), [[1, 83], [3, 51], [4, null]]);
  const note = packetHandoff(review);
  assert.equal(note.split("Wait for approval.").length, 2);
  assert.ok(note.includes(full) && note.includes("owner approval") && note.includes("Earlier work."));
  assert.equal(note.split("Source  ").length, 3);
  assert.match(note, /3 matches/);
  const view = renderToStaticMarkup(<AgentPacketView packet={packet} />);
  assert.match(view, /2 passages from 4 matches/);
  assert.match(view, /Review 3 matches in passage 1/);
  assert.match(view, /83% word match/);
  assert.doesNotMatch(view, /Copy command/);
});

test("shared words alone cannot combine partial phrases, ambiguous context or distinct revisions", () => {
  for (const [a, b, expected] of [
    ["ship.", "Do not ship.", 2], ["Start", "Start after tests.", 2],
    ["1.0", "1.01", 2], ["Pass.", "pass.", 2], ["Details.", "Details.", 1],
    ["保留。", "確認後。保留。", 1], ["保留。", "本日保留。", 2],
    ["مراجعة أولية؟", "مراجعة أولية؟ الموافقة مطلوبة.", 1],
    ["प्रकाशित करें।", "समीक्षा करें। प्रकाशित करें।", 1],
    ["Hold!", "Wait? Hold!", 1], ["Review.", "Review.\nThen approve.", 1],
  ] as const) {
    const packet = { ...readyPacket, evidence: [passageRow(a, "a"), passageRow(b, "b")] };
    assert.equal(reviewPacket(packet).passages.length, expected, b);
  }
  const short = passageRow("Review.", "a");
  const long = passageRow("Review. Wait.", "b");
  const other = passageRow("Review. Hold.", "c");
  assert.equal(reviewPacket({ ...readyPacket, evidence: [short, long, other] }).passages.length, 3);
  const pair = { ...short.proof.support[0] };
  for (const ref of [{ ...pair, memory_id: "b" }, { ...pair, valid_to: "2025-01-01" },
    { ...pair, content_hash: "separate" }, { ...pair, observed_at: "2026-06-01" }]) {
    const row = { ...short, proof: { ...short.proof, support: [ref] } };
    assert.equal(reviewPacket({ ...readyPacket, evidence: [row, long] }).passages.length, 2);
  }
});

test("disagreement and missing proof stay visible even when one quote contains another", () => {
  const short = passageRow("Review.", "a");
  const long = passageRow("Review. Wait.", "b");
  for (const change of [
    { opposition: [{ ref_id: "notes/earlier", historical: true }] },
    { opposition: [{ ref_id: "notes/current" }] }, { opposition_omitted: 1 },
    { status: "contested" }, { missing_proof: [] }, { detail_omitted: true },
    { temporal_state: "expired" }, { support: [] },
  ]) {
    const row = { ...short, proof: { ...short.proof, ...change } };
    const review = reviewPacket({ ...readyPacket, evidence: [long, row] });
    assert.equal(review.passages.length, 2);
    assert.equal(review.actions.length, 0);
    for (const ref of change.opposition ?? []) assert.ok(packetHandoff(review).includes(ref.ref_id));
  }
  for (const row of [{ ...short, topic_path: "other" }, { ...short, citation: "different" }, { ...short, proof: null }]) {
    assert.equal(reviewPacket({ ...readyPacket, evidence: [row, long] }).passages.length, 2);
  }
});
