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
  let packetCalls = 0;
  let holdProjects;
  let release;
  let started;
  const waiting = new Promise((resolve) => { started = resolve; });
  const delayed = new Promise((resolve) => { release = resolve; });

  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/memory/agent-packet") {
      packetCalls++;
      const { query, project } = route.request().postDataJSON();
      if (query === "late") { started(); await delayed; }
      if (query === "denied" || query === "failed") {
        return route.fulfill({ status: query === "denied" ? 403 : 502, json: { error: "fixture failure" } });
      }
      return route.fulfill({ json: {
        ok: true, schema_id: "agent_packet.v1", query, project: query === "mismatch" ? "wrong" : project,
        evidence: [{ text: "answer-" + query, project }],
        next_actions: [{ label: "Inspect", command: "inspect-" + query }],
      } });
    }
    if (url.pathname === "/api/telemetry/mindmap") {
      graphCalls++;
      if (holdProjects) await holdProjects;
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
    await page.getByText(/Check your connection and gateway/).waitFor();
    check("provider details stay hidden", !(await page.getByText("fixture failure").count()));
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
  const previousCalls = packetCalls;
  await page.getByRole("link", { name: /Ask about this project/ }).click();
  await page.waitForURL("**/console#selection=*");
  await page.waitForFunction(() => document.querySelector(".cl-packet-form input[list]")?.value === "second");
  const follow = page.url();
  check("Topics resumes only the verified project", !await ask.inputValue() && !await result.count() &&
    !follow.includes("second") && !follow.includes("latest") && await submit.isDisabled());
  const detached = await context.newPage();
  await detached.goto(follow);
  await detached.getByText(/linked project is unavailable/).waitFor({ timeout: 5000 });
  check("Console pointer stays in its tab", !await detached.getByLabel("Project", { exact: true }).inputValue());
  await detached.close();
  denied = true;
  await page.reload();
  await page.getByText(/linked project is unavailable/).waitFor();
  check("denied directory cannot preselect an earlier project", !await project.inputValue() && await submit.isDisabled());
  denied = false;
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".cl-packet-form input[list]")?.value === "second");
  async function delayDirectory() {
    let unblock;
    holdProjects = new Promise((resolve) => { unblock = resolve; });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByText(/Checking the project list/).waitFor();
    return async () => {
      holdProjects = undefined;
      unblock();
      await form.locator('option[value="second"]').waitFor({ state: "attached" });
    };
  }
  const afterEdit = await delayDirectory();
  await project.fill("first");
  await afterEdit();
  check("a delayed directory preserves manual input", await project.inputValue() === "first");
  const afterExpiry = await delayDirectory();
  await page.evaluate(() => {
    const key = "contextlattice.consoleSelection.v1";
    const latest = JSON.parse(sessionStorage.getItem(key));
    sessionStorage.setItem(key, JSON.stringify({ ...latest, expires: 0 }));
  });
  await afterExpiry();
  check("expiry while waiting prevents preselection", !await project.inputValue() && await submit.isDisabled());
  await page.reload();
  await page.getByText(/linked project is unavailable/).waitFor();
  check("an expired selection reveals no prior name", !await project.inputValue() && await submit.isDisabled());
  check("project selection never starts a question", packetCalls === previousCalls);
  await page.goto(target);
  await page.locator(".cl-tree-branch").first().waitFor();
  check("a follow-up keeps the earlier Topics pointer valid",
    await page.locator(".cl-topic-tree-panel h3").textContent() === "second");

  const topic = form.getByLabel("Topic path", { exact: true });
  await page.getByRole("button", { name: /Ask about this topic .*second-only/ }).first().click();
  await topic.waitFor();
  check("a topic selection carries the checked path without posting a question",
    await project.inputValue() === "second" && await topic.inputValue() === "second-only" &&
    !await ask.inputValue() && await submit.isDisabled() && packetCalls === previousCalls);
  check("topic pointer is opaque", new URL(page.url()).pathname === "/console" &&
    !page.url().includes("second") && !new URL(page.url()).search);
  blank = true;
  await page.reload();
  await page.getByText(/linked topic could not be confirmed/).waitFor();
  await ask.fill("new question");
  check("a missing topic cannot silently broaden the question",
    await submit.isDisabled() && await topic.inputValue() === "" && packetCalls === previousCalls);
  await page.getByRole("button", { name: "Use whole project" }).click();
  check("broadening is explicit and keeps the question", !await topic.count() &&
    await ask.inputValue() === "new question" && await submit.isEnabled() && packetCalls === previousCalls);
  blank = false;
  await page.goto(target);
  await page.locator(".cl-tree-branch").first().waitFor();

  const handoff = await context.newPage();
  handoff.setDefaultTimeout(8000);
  handoff.on("pageerror", (error) => errors.push(error.message));
  await handoff.setViewportSize({ width: 360, height: 800 });
  let note;
  let writes = 0;
  let checks = 0;
  let reads = 0;
  let change = false;
  let wrongQuestionFields = false;
  await handoff.route("**/api/memory/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === "/api/memory/write") {
      note = request.postDataJSON();
      writes++;
      if (writes > 1) return route.abort();
      return route.fulfill({ json: {
        ok: true, project: note.projectName, file: note.fileName, event_id: "one",
      } });
    }
    if (url.pathname === "/api/memory/agent-packet" && note) {
      const body = request.postDataJSON();
      const { project, query } = body;
      wrongQuestionFields ||= Object.keys(body).sort().join(",") !== "project,query" ||
        query.includes(note.content) || query.includes(note.fileName);
      checks++;
      return route.fulfill({ json: {
        ok: true, schema_id: "agent_packet.v1", project, query,
        decision_gate: { decision: "verify" },
        evidence: checks === 1 ? [] : [{
          citation: project + " / " + note.fileName + " / notes", text: note.content,
        }],
      } });
    }
    if (url.pathname === "/api/memory/raw" && note) {
      reads++;
      return route.fulfill({ json: {
        memory_id: url.searchParams.get("memory_id"),
        memory: { project: note.projectName, file: note.fileName, content: note.content,
          event_id: change ? "changed" : "one" },
      } });
    }
    return route.fallback();
  });
  await handoff.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text) => { window.fixtureHandoff = text; } },
    });
  });
  await handoff.goto(base + "/setup");
  const button = (name) => handoff.getByRole("button", { name, exact: true });
  const handoffError = handoff.locator(".handoff [role=alert]");
  const receipt = handoff.locator(".handoff-result");
  await handoff.waitForFunction(() => document.querySelector(".handoff input")?.value);
  const draft = handoff.locator("#handoff-decision");
  const initialDecision = await draft.inputValue();
  const localCopy = button("Download draft (.md)");
  await draft.fill("   ");
  check("empty decision has no download", await localCopy.isDisabled());
  // The test reads a temporary Playwright download and removes it immediately.
  const { readFile } = await import("node:fs/promises");
  for (const decision of ["  Keep the café offline.\nAsk 予算 before proceeding.\n", "Second draft, unchanged."]) {
    await draft.fill(decision);
    const [download] = await Promise.all([handoff.waitForEvent("download"), localCopy.press("Enter")]);
    try {
      check("fixed, private draft filename", download.suggestedFilename() === "ContextLattice-draft.md");
      check("the draft contains just the original UTF-8 decision",
        (await readFile(await download.path())).equals(Buffer.from(decision)));
    } finally {
      await download.delete();
    }
    check("no write, check or transfer from a draft", !writes && !checks && !reads &&
      await button("Check recall").isDisabled() && await draft.inputValue() === decision &&
      !await receipt.count());
    check("download keeps the note editable and focus on the action",
      await localCopy.evaluate(button => button === document.activeElement) && await draft.isEditable());
  }
  await draft.fill(initialDecision);
  check("draft text clears its download status", !await handoff.getByText(/Download requested/).count());
  check("visiting setup never saves a note", writes === 0 && await button("Check recall").isDisabled());
  async function selectFixtureWrite() {
    if (!await button("Save decision").isDisabled()) return;
    await handoff.getByText("Use a workspace write key", { exact: true }).click();
    // Only the intercepted fixture above receives this placeholder.
    await handoff.locator(".handoff input[type=password]").fill("fixture-only");
  }
  await selectFixtureWrite();
  await button("Save decision").press("Enter");
  await handoff.waitForFunction(() => document.activeElement.id === "handoff-question");
  await handoff.keyboard.press("Tab");
  await handoff.keyboard.press("Space");
  await handoffError.getByText(/No exact citation/).waitFor();
  check("missing evidence gives no success", reads === 0 && !(await receipt.count()));
  await button("Check recall").click();
  await receipt.getByText("Citation and saved note match").waitFor();
  check("retry sends only a question and project", !wrongQuestionFields && writes === 1 && checks === 2 && reads === 1);
  check("handoff fits a phone", await handoff.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check("copy requires a review", !await button("Copy handoff").count());
  await receipt.getByText("Review handoff", { exact: true }).click();
  const saveCopy = button("Save as text");
  await saveCopy.hover();
  const contrast = await saveCopy.evaluate((node) => {
    // The text and fill here are both opaque sRGB colors.
    function luminance(rgb) {
      const channels = rgb.match(/[\d.]+/g).map(Number);
      if (channels.length !== 3) return NaN;
      const [r, g, b] = channels.map(value => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const style = getComputedStyle(node);
    const text = luminance(style.color);
    const fill = luminance(style.backgroundColor);
    return (Math.max(text, fill) + 0.05) / (Math.min(text, fill) + 0.05);
  });
  check("save label stays readable on hover", contrast >= 4.5);
  const brief = await receipt.getByLabel("Handoff text").inputValue();
  await button("Copy handoff").click();
  await handoff.getByText("Handoff copied.").waitFor();
  check("only the reviewed decision is copied", brief.includes("Verification required") &&
    brief.includes(note.content) && (await handoff.evaluate(() => window.fixtureHandoff)) === brief &&
    checks === 2 && reads === 1 && writes === 1);
  change = true;
  await button("Check again").click();
  await handoffError.getByText(/could not be matched/).waitFor();
  check("a newer version invalidates the receipt", !(await receipt.count()) && writes === 1);
  await button("New example").click();
  await selectFixtureWrite();
  await button("Save decision").click();
  await handoffError.getByText(/could not be confirmed/).waitFor();
  await button("Check recall").click();
  await receipt.getByText("Source found without a write receipt").waitFor();
  check("a missing receipt cannot create a transferable note", !await receipt.getByText("Review handoff").count());
  check("recovery never claims a missing write receipt", writes === 2 &&
    !(await handoff.getByText("Write confirmed", { exact: true }).count()));
  await handoff.close();
  const localAccount = await context.newPage();
  localAccount.setDefaultTimeout(8000);
  localAccount.on("pageerror", (error) => errors.push(error.message));
  let providerCalls = 0;
  let mode = "local";
  await localAccount.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === "/api/public/auth-mode") {
      return route.fulfill({ json: mode === "missing" ? {} : { ok: true, authRequired: mode === "hosted" } });
    }
    if (url.pathname === "/api/auth/providers") {
      providerCalls++;
      return route.fulfill({ status: 503, json: { ok: false, error: "provider unavailable" } });
    }
    if (url.pathname === "/api/auth/session") return route.fulfill({ json: {} });
    return route.fallback();
  });
  for (const path of ["/auth/login", "/auth/register", "/auth/request-reset", "/auth/reset"]) {
    await localAccount.goto(base + path);
    await localAccount.getByRole("link", { name: "Try a first handoff" }).waitFor();
    check(path + " respects local mode", !(await localAccount.locator("main input").count()) && !providerCalls);
  }
  mode = "missing";
  await localAccount.goto(base + "/auth/register");
  await localAccount.getByRole("button", { name: "Try again" }).waitFor();
  check("unknown account mode cannot present a form", !(await localAccount.locator("main input").count()));
  mode = "hosted";
  const callbackUrl = "/setup";
  await localAccount.goto(base + "/auth/login?callbackUrl=" + encodeURIComponent(callbackUrl));
  await localAccount.getByText(/Other sign-in options are unavailable/).waitFor();
  const register = localAccount.getByRole("main").getByRole("link", { name: "Create account" });
  await register.click();
  await localAccount.getByText(/Other sign-in options are unavailable/).waitFor();
  const login = await localAccount.getByRole("main").getByRole("link", { name: "Sign in", exact: true }).getAttribute("href");
  check("provider outage keeps email and the return path", providerCalls === 2 &&
    new URL(login, base).searchParams.get("callbackUrl") === callbackUrl &&
    await localAccount.getByRole("main").getByRole("button", { name: "Create account" }).isEnabled());
  await localAccount.close();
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
