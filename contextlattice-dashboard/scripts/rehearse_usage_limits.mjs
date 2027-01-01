#!/usr/bin/env node
// Run from the dashboard with generated Prisma client and development dependencies.
// No customer database, provider credentials, running gateway or account required.
import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(import.meta.url);
const dashboard = resolve(dirname(file), "..");
const require = createRequire(file);
const origin = "https://app.example.invalid";
const schema = "dashboard.usage_limits.v1";

async function runIsolated() {
  const root = mkdtempSync(join(tmpdir(), "workspace-limits-"));
  try {
    const env = {
      PATH: process.env.PATH, HOME: root, TMPDIR: root, TMP: root, TEMP: root,
      XDG_CACHE_HOME: root, NODE_ENV: "test", CHECKPOINT_DISABLE: "1", TS_NODE_FILES: "true",
      PRISMA_HIDE_UPDATE_MESSAGE: "1", NEXT_TELEMETRY_DISABLED: "1",
      DATABASE_URL: "file:" + join(root, "empty.db"),
      TS_NODE_COMPILER_OPTIONS: JSON.stringify({ module: "commonjs", jsx: "react-jsx" }),
      APP_URL: origin, NEXTAUTH_URL: origin,
    };
    copyFileSync(join(dashboard, "prisma/schema.prisma"), join(root, "schema.prisma"));
    const db = spawnSync(process.execPath, [
      join(dashboard, "node_modules/prisma/build/index.js"), "db", "push", "--schema", "schema.prisma", "--skip-generate",
    ], { cwd: root, env, timeout: 60000 });
    assert.equal(db.status, 0, "Could not prepare a disposable SQLite database.");
    const child = fork(file, ["--fixture"], {
      execArgv: [], cwd: dashboard, env, timeout: 90000, stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let report;
    child.on("message", data => { report = data; });
    const [code] = await once(child, "exit");
    assert.equal(code, 0, "Exercise failed at " + (report?.step ?? "fixture startup"));
    assert.ok(report.schema_id === schema && report.ok === true);
    console.log(JSON.stringify(report));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

let step = "isolated setup";

async function exercise(db) {
  const workspaceId = "studio";
  const userId = "owner";
  await db.user.create({ data: { id: userId, email: "owner@example.invalid" } });
  await db.workspace.create({ data: { id: workspaceId, name: "Studio", slug: "studio", ownerId: userId } });
  await db.workspaceMember.create({ data: { userId, workspaceId, role: "owner" } });

  require("../lib/dashboardSession").getDashboardSession = async () => ({ user: { id: userId } });
  const budgets = require("../app/api/workspace/budget/route");
  const reports = require("../app/api/usage/events/route");
  const writes = require("../app/api/memory/write/route");
  const post = (handler, path, body) => handler.POST(new Request(origin + path, {
    method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body),
  }));
  const limit = (expectedBudgetId, tokenLimit, costLimitUsd) => post(budgets, "/api/workspace/budget", {
    workspaceId, expectedBudgetId, tokenLimit, costLimitUsd,
  });
  const report = (tokens, costUsd) => post(reports, "/api/usage/events", { tokens, costUsd });
  const write = () => post(writes, "/api/memory/write", {
    projectName: "example", fileName: "note.md", content: "x".repeat(240),
  });
  const get = async () => (await budgets.GET()).json();

  step = "budget history";
  assert.equal((await limit(null, 125, 0.3)).status, 200);
  const first = (await get()).budget;
  assert.equal((await limit(first.id, 100, null)).status, 400);
  const edits = await Promise.all([limit(first.id, 100, 0.3), limit(first.id, 100, 0.3)]);
  assert.deepEqual(edits.map(r => r.status).sort(), [200, 409]);
  assert.equal(await db.usageBudget.count({ where: { active: true } }), 1);
  assert.equal(await db.auditLog.count({ where: { action: "budget.create" } }), 2);
  const { budget } = await get();
  assert.equal(budget.costLimitUsd, 0.3);

  step = "budget audit rollback";
  await db.$executeRaw`CREATE TRIGGER reject_changes BEFORE INSERT ON AuditLog
    WHEN NEW.action='budget.create' BEGIN SELECT RAISE(ABORT, 'test rejection'); END`;
  assert.equal((await limit(budget.id, 5, 0)).status, 503);
  assert.equal((await get()).budget.id, budget.id);
  assert.equal(await db.usageBudget.count(), 2);
  await db.$executeRaw`DROP TRIGGER reject_changes`;

  step = "pending memory write";
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let gatewayCalls = 0;
  globalThis.fetch = async (url) => {
    assert.equal(new URL(url).pathname, "/memory/write");
    gatewayCalls++;
    started.resolve();
    await release.promise;
    return Response.json({ ok: gatewayCalls === 1 });
  };
  const running = write();
  await Promise.race([started.promise, new Promise((_, reject) => setTimeout(reject, 10000).unref())]);
  assert.equal((await get()).usage.tokens, 60);
  assert.equal((await report(60, 0)).status, 402);
  assert.equal((await write()).status, 402);
  assert.equal(gatewayCalls, 1);
  release.resolve();
  assert.equal((await running).status, 200);

  step = "rejected memory write";
  assert.equal((await limit(budget.id, 120, 0.3)).status, 200);
  assert.equal((await write()).status, 502);
  assert.equal((await get()).usage.tokens, 60);

  step = "concurrent usage reports";
  assert.equal((await report(-1, 0)).status, 400);
  assert.equal((await report(0, 0.1)).status, 200);
  const burst = await Promise.all([report(60, 0.2), report(60, 0.2), report(60, 0.2)]);
  assert.deepEqual(burst.map(r => r.status).sort(), [200, 402, 402]);
  assert.equal((await report(0, 1e-18)).status, 402);
  const { usage } = await get();
  assert.equal(usage.tokens, 120);
  assert.ok(Math.abs(usage.costUsd - 0.3) < Number.EPSILON);
  assert.equal(await db.usageEvent.count(), 3);
  return {
    ok: true, schema_id: schema, live: false, simulated_gateway_calls: gatewayCalls,
    concurrent_budget_edits: edits.length, concurrent_reports: burst.length,
    reports_accepted: burst.filter(r => r.ok).length, tokens: usage.tokens,
  };
}

async function runFixture() {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.APP_URL, origin);
  assert.equal(process.env.DATABASE_URL, "file:" + join(tmpdir(), "empty.db"));
  require("tsconfig-paths/register");
  require("ts-node/register");
  const { prisma } = require("../lib/db");
  try {
    assert.equal(await prisma.user.count(), 0);
    return await exercise(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv.length === 2) {
  await runIsolated();
} else if (process.send && process.argv[2] === "--fixture" && process.argv.length === 3) {
  try {
    process.send(await runFixture());
  } catch {
    process.send({ ok: false, step });
    process.exitCode = 1;
  }
} else {
  console.error("Usage: node scripts/rehearse_usage_limits.mjs");
  process.exitCode = 1;
}
