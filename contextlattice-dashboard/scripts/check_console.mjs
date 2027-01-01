// Run against the isolated production build. All project data and clipboard
// operations stay in this browser context.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { chromium } from "playwright";
import next from "next";

const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const base = "http://127.0.0.1:" + port;
const app = next({ dev: false, hostname: "127.0.0.1", port });
const source = "atlas / notes/review.md / memory_bank / release";

function response(project, query) {
  const packet = {
    ok: true, schema_id: "agent_packet.v1", project, query,
    decision_gate: { decision: "act", refusal: false },
    uncertainty: { status: "grounded", source_complete: true },
    evidence: [{ text: "Review the technical preview.", citation: source, relevance: 0.84 }],
    token_budget: { actual_tokens: 900, within_hard_limit: true },
    next_actions: [{ label: "Inspect", command: "inspect-example" }],
    prompt: "excluded-field", session_id: "excluded-field",
    continuation: { status: "succeeded", result_state: "ready", token: "excluded-field" },
  };
  if (query === "partial") packet.uncertainty = { status: "partial_alignment", reasons: ["Dates differ."] };
  if (query === "refusal") packet.decision_gate.refusal = true;
  if (query === "pending") packet.continuation.status = "pending";
  if (query === "uncited") delete packet.evidence[0].citation;
  if (query === "empty") packet.evidence = [];
  if (query === "foreign") packet.evidence[0].project = "other";
  if (query === "dispute") {
    packet.evidence[0].proof = {
      status: "contested", opposition: [{ ref_id: "notes/opposition.md" }], missing_proof: ["Final date"],
    };
  }
  if (query === "wide") {
    packet.evidence[0].text = "x".repeat(340);
    packet.evidence[0].citation = "atlas / " + "m".repeat(200);
  }
  return packet;
}

function check(name, passed) {
  assert.ok(passed, name);
  console.log("PASS", name);
}

let browser;
let release;
const delayed = new Promise((resolve) => { release = resolve; });
const deadline = setTimeout(() => { console.error("Console check timed out"); process.exit(1); }, 90000);
try {
  await app.prepare();
  server.on("request", app.getRequestHandler());
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ serviceWorkers: "block", reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  const errors = [];
  const posts = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (text) => {
        if (window.denyCopy) throw new Error("Clipboard unavailable");
        window.copies.push(text);
      },
    } });
  });
  let started;
  const waiting = new Promise((resolve) => { started = resolve; });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (route.request().method() !== "GET") posts.push(url.pathname);
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/memory/agent-packet") {
      const { project, query } = route.request().postDataJSON();
      if (query === "late") { started(); await delayed; }
      return route.fulfill({ json: response(project, query) });
    }
    if (url.pathname === "/api/telemetry/mindmap") {
      return route.fulfill({ json: { projects: [{ project: "atlas" }, { project: "atlas" }, { project: "__all__" }] } });
    }
    return route.fulfill({ json: { authRequired: false } });
  });

  await page.goto(base + "/console", { waitUntil: "networkidle" });
  const form = page.locator(".cl-packet-form");
  const ask = form.getByLabel("Task or decision");
  const project = form.getByLabel("Project", { exact: true });
  const submit = form.locator("button[type=submit]");
  const result = page.getByTestId("agent-packet-result");
  const preview = result.locator("summary", { hasText: "Preview handoff" });
  const handoff = result.getByLabel("Handoff text");
  const copy = result.getByRole("button", { name: "Copy handoff" });
  const run = async (q) => {
    await ask.fill(q);
    await submit.click();
    await result.waitFor();
  };
  await form.locator('option[value="atlas"]').waitFor({ state: "attached" });
  check("single project suggestions", await form.locator("option").count() === 1);
  check("no implicit project read", !posts.length && !await project.inputValue() && await submit.isDisabled());
  await project.fill("atlas");
  for (const q of ["partial", "pending", "uncited", "empty", "refusal", "foreign", "dispute"]) {
    await run(q);
    check(q + " hides commands", !await result.locator(".cl-copy-button").count() && !(await result.textContent()).includes("inspect-example"));
    if (["uncited", "empty", "refusal", "foreign"].includes(q)) check(q + " has no transferable note", !await preview.count());
    if (q === "partial") check("partial act downgraded", await result.locator(".cl-gate--verify").count() && (await result.textContent()).includes("Dates differ."));
    if (q === "foreign") check("wrong project withheld", !(await result.textContent()).includes("technical preview"));
  }
  await preview.focus();
  await page.keyboard.press("Enter");
  const text = await handoff.inputValue();
  check("both sides and the gap are in the preview", [source, "notes/opposition.md", "Final date", "Verification required"].every((s) => text.includes(s)));
  check("metadata and commands excluded", !/excluded-field|inspect-example/.test(text));
  check("opening preview never copies", (await page.evaluate(() => window.copies.length)) === 0);
  await copy.click();
  check("clipboard matches preview exactly", (await page.evaluate(() => window.copies.pop())) === text);
  await page.evaluate(() => { window.denyCopy = true; });
  await copy.click();
  await result.getByText(/handoff is selected/).waitFor();
  check("clipboard fallback selects the whole note", await handoff.evaluate((el) =>
    document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length));
  await page.evaluate(() => { window.denyCopy = false; });
  await ask.fill("late");
  check("editing retires the note", !await handoff.count() && !await result.count());
  await submit.click();
  await waiting;
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  check("cancel releases the form", await submit.isEnabled() && !await result.count());
  await run("current");
  release();
  await page.waitForLoadState("networkidle");
  await result.getByRole("button", { name: "Copy command 1" }).click();
  check("supported command remains copy-only", (await page.evaluate(() => window.copies.pop())) === "inspect-example");
  await preview.click();
  check("late response cannot replace current note", (await handoff.inputValue()).includes('"current"'));
  await run("wide");
  await preview.click();
  // A wide row can remain mounted until ResizeObserver runs. Check each
  // frame during the change, as well as the final expanded preview.
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.locator(".shell-nav > .shell-nav-link").first().waitFor();
  await page.setViewportSize({ width: 320, height: 800 });
  const frameWidths = await page.evaluate(async () => {
    const samples = [document.documentElement.scrollWidth];
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      samples.push(document.documentElement.scrollWidth);
    }
    return samples;
  });
  check("wide controls never overflow a narrow screen", frameWidths.every((n) => n <= 321));
  const jump = result.getByRole("button", { name: "Read the handoff" });
  await preview.click();
  check("mobile jump starts with a closed preview", !await handoff.isVisible() && await jump.isVisible());
  await jump.focus();
  await page.keyboard.press("Enter");
  check("mobile jump opens the handoff and focuses its summary", await handoff.isVisible() &&
    await preview.evaluate((el) => document.activeElement === el));
  await result.getByRole("button", { name: "Back to evidence" }).click();
  check("mobile user can return to the evidence", await jump.evaluate((el) => document.activeElement === el));
  for (const size of [100, 200]) {
    await page.evaluate((percent) => { document.documentElement.style.fontSize = percent + "%"; }, size);
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 &&
        [...document.querySelectorAll(".cl-agent-workbench :is(summary,input,button)")].every((node) => {
          const r = node.getBoundingClientRect();
          if (node.matches(".cl-preview-jump") && getComputedStyle(node).display === "none") {
            return document.querySelector(".cl-packet-columns").getBoundingClientRect().width > 720;
          }
          return r.height >= 44 && r.left >= 0 && r.right <= innerWidth + 1;
        }));
      check(width + "px at " + size + "% fits the preview and controls", fits);
    }
  }
  check("only manual packet requests posted", posts.length === 10 && posts.every((p) => p === "/api/memory/agent-packet"));
  check("project and question stay out of the URL", page.url() === base + "/console");
  assert.deepEqual(errors, []);
  console.log("PASS no page errors");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  release();
  clearTimeout(deadline);
  if (browser) await browser.close();
  await new Promise((done) => server.close(done));
  await app.close();
}
