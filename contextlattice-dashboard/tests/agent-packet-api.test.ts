import assert from "node:assert/strict";
import test from "node:test";

import { POST } from "../app/api/memory/agent-packet/route";

test("agent packet API forces the bounded compact synthesis contract", async () => {
  const originalFetch = globalThis.fetch;
  let requestBody: any = null;
  let requestedUrl = "";
  globalThis.fetch = async (input, init) => {
    requestedUrl = String(input);
    requestBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ ok: true, schema_id: "agent_packet.v1", project: "demo", query: "release truth", evidence: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const response = await POST(new Request("http://127.0.0.1/api/memory/agent-packet", {
      method: "POST",
      body: JSON.stringify({ query: "release truth", project: "demo", output_mode: "full", hard_limit_tokens: 99999 }),
    }));
    assert.equal(response.status, 200);
    assert.match(requestedUrl, /\/memory\/synthesis-pack\/v2$/);
    assert.equal(requestBody.output_mode, "agent_packet.v1");
    assert.equal(requestBody.hard_limit_tokens, 4000);
    assert.equal(requestBody.query, "release truth");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("agent packet API rejects missing queries before calling the gateway", async () => {
  const response = await POST(new Request("http://127.0.0.1/api/memory/agent-packet", {
    method: "POST",
    body: "{}",
  }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "query_required");
});

test("agent packet API rejects non-object JSON", async () => {
  const response = await POST(new Request("http://127.0.0.1/api/memory/agent-packet", {
    method: "POST",
    body: "null",
  }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "json_object_required");
});

test("agent packet API rejects stale, incomplete and mismatched replies", async () => {
  const original = globalThis.fetch;
  try {
    const request = { query: "handoff", project: "second" };
    for (const override of [{ project: "first" }, { query: "last" }, { project: undefined }, { ok: false }, { ok: undefined }]) {
      globalThis.fetch = async () => Response.json({
        ok: true, schema_id: "agent_packet.v1", ...request, ...override, evidence: [{ text: "excluded" }],
      });
      const res = await POST(new Request("http://localhost/api/memory/agent-packet", {
        method: "POST", body: JSON.stringify(request),
      }));
      assert.equal(res.status, 502);
      assert.doesNotMatch(await res.text(), /excluded/);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("agent packet rejects missing, ambiguous and truncated scopes before retrieval", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("unexpected retrieval"); };
  try {
    for (const override of [{ project: undefined }, { project: " " }, { project: " ALL " },
      { project: "__All__" }, { project: "界".repeat(41) }, { query: "界".repeat(534) }]) {
      const response = await POST(new Request("http://localhost/api/memory/agent-packet", {
        method: "POST", body: JSON.stringify({ query: "status", project: "second", ...override }),
      }));
      assert.equal(response.status, 400);
    }
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("agent packet API never treats a shortened question as a verified answer", async () => {
  const original = globalThis.fetch;
  try {
    for (const query of ["partial", "full question"]) {
      globalThis.fetch = async () => Response.json({
        ok: true, schema_id: "agent_packet.v1", project: "demo", query,
        token_budget: { query_shortened: true }, evidence: [{ text: "excluded" }],
      });
      const response = await POST(new Request("http://localhost/api/memory/agent-packet", {
        method: "POST", body: JSON.stringify({ project: "demo", query: "full question" }),
      }));
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { ok: false, error: "query_shortened" });
    }
  } finally {
    globalThis.fetch = original;
  }
});
