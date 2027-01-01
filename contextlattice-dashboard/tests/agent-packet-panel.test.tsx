import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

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
