import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import FirstHandoff from "../components/FirstHandoff";
import {
  exampleNote, findCitedDecision, matchesCurrentNote, memoryId, noteIssue,
  terminalCheck, terminalWrite, writeReceipt,
} from "../lib/firstHandoff";
import { packetFailure, questionIssue } from "../lib/packetQuestion";
import { AgentPacketWorkbench } from "../components/AgentPacketWorkbench";

test("agent packet workbench renders gate, evidence, and copy-only actions", () => {
  const html = renderToStaticMarkup(<AgentPacketWorkbench initialPacket={{
    schema_id: "agent_packet.v1",
    decision_gate: { decision: "verify" },
    uncertainty: { status: "partial_alignment" },
    token_budget: { actual_tokens: 720 },
    token_impact: { net_token_delta: 1280 },
    evidence: [{ text: "Release test passed.", citation: "release-proof.json", relevance: 0.92 }],
    next_actions: [{ label: "Inspect proof", command: "cat release-proof.json", reason: "Verify locally." }],
  }} />);
  assert.match(html, /Project memory/);
  assert.match(html, /What does the evidence show\?/);
  assert.match(html, /verify/);
  assert.match(html, /Release test passed/);
  assert.match(html, /Copy, never auto-run/);
  assert.match(html, /aria-label="Copy command 1"/);
  assert.doesNotMatch(html, /Execute/);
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
