// Run AUTH_REQUIRED=false node scripts/check_installation.mjs after a production build.
// Keep browser requests on loopback, with a synthetic account and no system clipboard.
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
const errors = [];
let browser;
try {
  await app.prepare();
  server.on("request", app.getRequestHandler());
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw Error("disabled"); } } });
  });
  const main = page.getByRole("main");
  const button = name => main.getByRole("button", { name });
  const writes = [];
  await context.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (request.method() !== "GET" || url.pathname.includes("billing")) writes.push(url.pathname);
    return route.fulfill({ json: { ok: true, authRequired: false } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/downloads", { waitUntil: "networkidle" });
  const project = main.getByLabel("Project name");
  const profile = main.getByLabel("Choose an installed agent");
  const install = button(/^Copy Integrate$/);
  await profile.waitFor();
  check("one clear local entry point", (await main.locator("h1").allTextContents()).join("") === "Install ContextLattice");
  check("no profile selected or edits proposed", !(await profile.inputValue()) && !(await install.count()));
  await profile.selectOption("pi");
  check("missing project cannot fall back to a different repository", !(await install.count()));
  for (const invalid of ["all", "__all__", "-draft", "foo/bar", "one'two", "多".repeat(41)]) {
    await project.fill(invalid);
    check("unsupported project never reaches a command", !(await install.count()));
  }
  await main.locator("summary").filter({ hasText: "Give these steps" }).click();
  await project.fill("  Handoff café_7  ");
  const profiles = ["codex", "claude-code", "opencode", "hermes-agent", "hermes-ultra", "omp", "mercury-agent", "pi", "droid"];
  const command = name => button(name).locator("..").locator("code").textContent();
  for (const id of profiles) {
    await profile.selectOption(id);
    const suffix = " --repo . --agents " + id + " --project 'Handoff café_7'";
    const integrate = "contextlattice_adopt integrate" + suffix;
    check("preview, apply, check, doctor and agent instructions agree for " + id,
      await command("Copy Preview integration") === integrate + " --dry-run --pretty" &&
      await command(/^Copy Integrate$/) === integrate + " --pretty" &&
      await command("Copy Check integration") === integrate + " --check --pretty" &&
      await command("Copy Check local setup") === "contextlattice_doctor" + suffix + " --pretty" &&
      (await command("Copy Setup instructions")).includes(integrate + " --check --pretty"));
  }
  await install.scrollIntoViewIfNeeded();
  const before = await install.boundingBox();
  await install.hover();
  const after = await install.boundingBox();
  check("hover keeps the click target stable", before.x === after.x && before.y === after.y);
  await install.click();
  check("clipboard denial selects a single command", await page.evaluate(() => window.getSelection().toString()) ===
    await command(/^Copy Integrate$/));
  await project.fill("my-repository");
  check("changing project removes stale generated commands", !(await main.textContent()).includes("Handoff café"));
  await main.locator("summary").filter({ hasText: "Build from source" }).click();
  check("local configuration is preserved", await command("Copy Keep existing configuration") === "test -e .env || cp .env.example .env");
  for (const size of [100, 200]) {
    await page.evaluate(size => document.documentElement.style.fontSize = size + "%", size);
    for (const width of [320, 390, 768, 1340]) {
      await page.setViewportSize({ width, height: 844 });
      check("layout " + width + " at " + size + "%", await page.evaluate(() =>
        document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll("main button,main a,main input,main select")].every(el => {
          const rect = el.getBoundingClientRect();
          return !rect.width || (rect.height >= 43.5 && rect.left >= -1 && rect.right <= innerWidth + 1);
        })));
    }
  }
  check("no local profile or project is sent to an account", !writes.length);
  check("no page errors", !errors.length);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await app.close();
}
