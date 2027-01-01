// Run AUTH_REQUIRED=false node scripts/check_workspace_settings.mjs after a production build.
// The app is real. Only loopback navigation and synthetic API responses are allowed.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import next from "next";
import { chromium } from "playwright";

const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const base = "http://127.0.0.1:" + port;
const app = next({ dev: false, hostname: "127.0.0.1", port });
const check = (label, ok) => { assert.ok(ok, label); console.log("PASS", label); };
const workspace = { id: "studio", name: "Print studio", slug: "studio", role: "owner", status: "active" };
const members = [{ id: "one", role: "owner", email: "owner@example.invalid", self: true, owner: true }];
const plan = Promise.withResolvers();
let budget = { workspaceId: workspace.id, id: "v1", tokenLimit: 100000, costLimitUsd: 75 };
const changes = [];
const errors = [];
let browser, local = false, failedAudit = false;
try {
  await app.prepare();
  server.on("request", app.getRequestHandler());
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.name));
  await context.route("**/*", async (route) => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== base) {
      errors.push("unexpected external request");
      return route.abort();
    }
    if (!pathname.startsWith("/api/")) return route.continue();
    if (local && pathname.startsWith("/api/workspace/")) errors.push("unexpected account request");
    const reply = (data, status = 200) => route.fulfill({ status, json: { ok: status === 200, ...data } });
    if (pathname === "/api/acquisition/claim") return reply({ claimed: false });
    if (pathname === "/api/workspace/budget" && request.method() === "POST") {
      const body = request.postDataJSON();
      changes.push(body);
      budget = { id: "v" + (changes.length + 1), workspaceId: workspace.id,
        tokenLimit: body.tokenLimit, costLimitUsd: body.costLimitUsd };
      return reply({ workspaceId: workspace.id, budget });
    }
    if (request.method() !== "GET") {
      errors.push("unexpected mutation");
      return route.abort();
    }
    switch (pathname) {
      case "/api/public/auth-mode": return reply({ authRequired: !local });
      case "/api/auth/session": return reply({ user: { id: "one", email: members[0].email } });
      case "/api/workspace/current": return reply({ workspace });
      case "/api/workspace/api-keys":
        await plan.promise;
        return reply({ keys: [], planId: "local", limit: 3 });
      case "/api/workspace/audit": return failedAudit ? reply({}, 503) : reply({ logs: [] });
      case "/api/workspace/budget":
        return reply({ workspaceId: workspace.id, canEdit: true, enforced: true, budget, usage: { tokens: 45, costUsd: 0.01 } });
      default: return reply({});
    }
  });

  const button = (name) => page.getByRole("button", { name, exact: true });
  const exportData = button("Download export JSON");
  const remove = button("Request deletion");
  await page.setViewportSize({ width: 390, height: 844 });
  local = true;
  await page.goto(base + "/settings", { waitUntil: "networkidle" });
  await page.getByText("Local runtime settings stay local.").waitFor();
  check("local mode makes no workspace requests", !errors.length && !await exportData.isVisible());
  local = false;
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText("Checking workspace settings…").waitFor();
  check("owner actions wait for workspace reads", !await exportData.isVisible() && !await remove.isVisible());
  plan.resolve();
  await exportData.waitFor();
  check("confirmed panels appear", await remove.isVisible());
  failedAudit = true;
  await page.reload();
  await page.getByText("Activity unavailable. Retry").waitFor();
  check("failed activity stays distinct from empty history", !await page.getByText("No audit events yet.").isVisible());
  failedAudit = false;
  await button("Activity unavailable. Retry").click();
  await page.getByText("No audit events yet.").waitFor();
  const tokens = page.getByLabel("Token limit", { exact: true });
  const cost = page.getByLabel("Cost limit (USD)", { exact: true });
  await page.locator('input[value="100000"]').waitFor();
  check("both saved limits prefill", await tokens.inputValue() === "100000" && await cost.inputValue() === "75");
  await tokens.fill("85000");
  await button("Save budget").click();
  await page.getByText("Budget saved.").waitFor();
  assert.deepEqual(changes, [{
    workspaceId: workspace.id, expectedBudgetId: "v1", tokenLimit: 85000, costLimitUsd: 75, confirmRemoval: false,
  }]);
  check("one-field edit preserves the other limit", await cost.inputValue() === "75");
  await cost.fill("seventy");
  await button("Save budget").click();
  await page.getByText(/Enter a non-negative USD/).waitFor();
  check("invalid amounts stay local", changes.length === 1 && await cost.getAttribute("aria-invalid") === "true");
  await cost.fill("");
  await button("Save budget").click();
  await button("Confirm removal").waitFor();
  check("removal waits for confirmation", changes.length === 1);
  await button("Cancel").click();
  await button("Undo edits").click();
  check("cancel is reversible", changes.length === 1 && await cost.inputValue() === "75");
  await cost.fill("");
  await button("Save budget").click();
  await button("Confirm removal").click();
  await page.getByText("Budget saved.").waitFor();
  check("explicit removal uses the latest version",
    changes.length === 2 && changes[1].confirmRemoval && changes[1].costLimitUsd === null &&
    changes[1].tokenLimit === 85000 && changes[1].expectedBudgetId === "v2");
  check("no outside requests or errors", errors.length === 0);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  plan.resolve();
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await app.close();
}
