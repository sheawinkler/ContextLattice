// Use an isolated production build, with all API responses supplied by local fixtures.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { once } from "node:events";
import next from "next";

const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const base = "http://127.0.0.1:" + port;
const app = next({ dev: false, hostname: "127.0.0.1", port });
let browser;
const deadline = setTimeout(() => { console.error("Continuity test timed out"); process.exit(1); }, 90000);
try {
  await app.prepare();
  server.on("request", app.getRequestHandler());
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const failures = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  let denied = false;
  let blank = false;
  let graphCalls = 0;
  let release;
  let started;
  const waiting = new Promise((resolve) => { started = resolve; });
  const delayed = new Promise((resolve) => { release = resolve; });

  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/memory/agent-packet") {
      const { query, project } = route.request().postDataJSON();
      if (query === "late") { started(); await delayed; }
      if (query === "denied" || query === "failed") {
        return route.fulfill({ status: query === "denied" ? 403 : 502, json: { error: "fixture failure" } });
      }
      return route.fulfill({ json: {
        schema_id: "agent_packet.v1", query, project: query === "mismatch" ? "wrong" : project,
        evidence: [{ text: "answer-" + query, project }],
        next_actions: [{ label: "Inspect", command: "inspect-" + query }],
      } });
    }
    if (url.pathname === "/api/telemetry/mindmap") {
      graphCalls++;
      if (denied) return route.fulfill({ status: 403, json: { error: "unavailable" } });
      const project = url.searchParams.get("project");
      const projects = ["first", "second"].map((project) => ({ project, events: 3 }));
      const nodes = projects.filter((p) => project === "__all__" || p.project === project)
        .filter((p) => !blank || p.project !== "second")
        .map(({project}) => ({ project, path: project+"-only", label: project+"-only",
          eventCount: 3, id: project, depth: 1, uniqueAgents: [], uniqueSessions: [] }));
      return route.fulfill({ json: { project, projects, nodes, edges: [], topPaths: nodes, stalePaths: nodes } });
    }
    return route.fulfill({ json: { authRequired: false } });
  });

  const check = (label, ok) => { console.log(ok ? "PASS" : "FAIL", label); if (!ok) failures.push(label); };
  const form = page.locator(".cl-packet-form");
  const ask = form.getByLabel("Task or decision");
  const project = form.getByLabel("Project", { exact: true });
  const submit = form.locator("button");
  const result = page.getByTestId("agent-packet-result");
  const noResult = async () => !(await result.count()) && !(await page.locator(".cl-copy-button").count());
  async function run(value) {
    await ask.fill(value);
    await submit.click();
  }
  async function hide(hidden) {
    await page.evaluate((value) => {
      for (const [field, state] of [["visibilityState", "hidden"], ["hidden", true]]) {
        if (value) Object.defineProperty(document, field, { configurable: true, value: state });
        else delete document[field];
      }
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  }
  await page.goto(base + "/console");
  await page.getByRole("link", { name: "Console", exact: true }).first().waitFor();
  await ask.fill("scope");
  await project.fill("__ALL__");
  check("workspace alias cannot submit a project question", await submit.isDisabled());
  await project.fill("second");
  for (const query of ["denied", "failed"]) {
    await run("old");
    await result.getByText("answer-old").waitFor();
    await ask.fill(query);
    check("edit clears evidence and actions before " + query, await noResult());
    await submit.click();
    await page.getByText("fixture failure").waitFor();
    check(query + " clears previous response", await noResult());
  }
  await run("revoked");
  await result.getByText("answer-revoked").waitFor();
  await hide(true);
  await hide(false);
  check("return to Console requires fresh evidence", await noResult());
  await run("mismatch");
  await page.locator(".cl-agent-workbench button[type=submit]:enabled").waitFor();
  check("wrong project reply rejected", await noResult());
  await run("late");
  await waiting;
  await project.fill("first");
  const canRetry = await submit.isEnabled();
  if (canRetry) {
    await run("current");
    await result.getByText("answer-current").waitFor();
  }
  release();
  await page.waitForLoadState("networkidle");
  check("late request cannot overwrite replacement", canRetry && (await result.innerText()).includes("answer-current"));
  await project.fill("second");
  await run("latest");
  await result.getByText("answer-latest").waitFor();
  await page.getByRole("link", { name: "Open Topics", exact: true }).first().click();
  await page.waitForURL("**/mindmap*");
  const target = page.url();
  check("no project or query in address", !target.includes("second") && !target.includes("latest"));
  for (const phase of ["navigation", "reload"]) {
    await page.locator(".cl-project-button").first().waitFor();
    check(phase + " keeps second project", await page.locator(".cl-topic-tree-panel h3").textContent() === "second");
    check(phase + " isolates lists", !(await page.locator(".cl-topic-sidecar").innerText()).includes("first-only"));
    if (phase === "navigation") await page.reload();
  }
  await page.waitForLoadState("networkidle");
  const branches = page.getByTestId("topic-branches");
  await branches.getByRole("button", { name: /second-only/ }).click();
  check("scoped topic navigation", (await branches.innerText()).includes("No deeper branches returned."));
  await branches.getByRole("button", { name: "Back to second" }).click();
  check("return to the same project", !(await branches.innerText()).includes("first-only"));
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await page.waitForLoadState("networkidle");
  await page.locator(".cl-tree-branch").first().waitFor();
  check("restored page reloads selected topics", (await page.locator(".cl-topic-layout").innerText()).includes("second-only"));
  await page.clock.install();
  await hide(true);
  check("hidden tab clears project evidence", !(await page.locator(".cl-tree-branch").count()));
  await page.waitForLoadState("networkidle");
  const before = graphCalls;
  await page.clock.fastForward(65000);
  await page.waitForLoadState("networkidle");
  check("hidden graph makes no refresh calls", graphCalls === before);
  blank = true;
  const refresh = page.waitForResponse((r) => r.url().includes("/api/telemetry/mindmap?project=second"));
  await hide(false);
  await refresh;
  await page.waitForLoadState("networkidle");
  check("resumed empty graph clears lists", !(await page.locator(".cl-topic-layout").innerText()).includes("second-only"));
  const other = await context.newPage();
  await other.goto(target);
  await other.waitForLoadState("networkidle");
  check("another tab cannot reuse a scoped selection", !(await other.locator(".cl-tree-branch").count()));
  await other.close();
  blank = true;
  await page.reload();
  await page.waitForLoadState("networkidle");
  check("empty project never falls back", !(await page.locator(".cl-topic-layout").innerText()).includes("first-only"));
  denied = true;
  await page.reload();
  await page.waitForLoadState("networkidle");
  check("denial visible without graph or fallback", (await page.locator(".cl-topic-layout [role=alert]").count()) > 0
    && !(await page.locator(".cl-tree-branch, .ops-mindmap-select").count()));
  console.log("graph requests observed", graphCalls);
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await app.close();
  clearTimeout(deadline);
}
