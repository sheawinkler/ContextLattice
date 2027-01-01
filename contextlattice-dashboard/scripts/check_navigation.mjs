// After a production build, run AUTH_REQUIRED=false node scripts/check_navigation.mjs.
// Exercise the rendered shell with loopback-only synthetic account responses.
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
  for (const role of ["local", "guest", "member", "unavailable", "no-script"]) {
    const page = await browser.newPage({
      javaScriptEnabled: role !== "no-script",
      serviceWorkers: "block",
      viewport: { width: 390, height: 844 },
    });
    page.setDefaultTimeout(6000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      if (url.pathname === "/api/public/auth-mode") {
        return route.fulfill({ status: role === "unavailable" ? 503 : 200, json: { authRequired: role !== "local" } });
      }
      if (url.pathname === "/api/auth/session") {
        return route.fulfill({ json: role === "member" ? {
          user: { id: "example", name: "Long name ".repeat(40), email: "example@example.invalid" },
          expires: "2099-01-01T00:00:00Z",
        } : null });
      }
      if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
      return route.continue();
    });
    const nav = page.getByRole("navigation", { name: "Primary" });
    const menu = nav.locator("summary");
    const opened = () => nav.locator("details").evaluate(node => node.open);
    const focused = locator => locator.evaluate(node => node === document.activeElement);
    const ready = { local: "/setup", member: "/console", guest: "/auth/register" }[role];
    await page.goto(base + "/pricing");
    if (ready) await nav.locator('a[href="' + ready + '"]').waitFor({ state: "attached" });
    if (role === "unavailable") await page.waitForLoadState("networkidle");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    check(role + " starts with a visible skip link", await focused(skip) && (await skip.boundingBox()).y >= 0);
    await page.keyboard.press("Enter");
    await page.locator("main:focus").waitFor();
    check(role + " skips to main", await focused(page.getByRole("main")));
    await menu.focus();
    await page.keyboard.press("Enter");
    await nav.getByRole("link", { name: "Pricing" }).waitFor();
    const links = await nav.getByRole("link").evaluateAll(nodes => nodes.map(node => node.pathname));
    const workspace = role === "local" || role === "member";
    check(role + " gets the right destinations",
      links.includes("/pricing") && links.includes("/downloads") && links.includes("/legal/terms")
      && links.includes("/console") === workspace && links.includes("/setup") === workspace
      && !links.includes("/billing") && links.includes("/auth/login") === (role === "guest")
      && links.includes("/auth/register") === (role === "guest") && new Set(links).size === links.length);
    check(role + " identifies the active page", await nav.locator('a[aria-current="page"]').count() === 1
      && await nav.locator('a[aria-current="page"]').getAttribute("href") === "/pricing");

    if (role === "no-script") {
      await menu.click();
      check("native disclosure also closes without scripts", !await opened());
      await page.close();
      continue;
    }

    await page.keyboard.press("Tab");
    check(role + " tabs into the menu", await focused(nav.getByRole("link").first()));
    await page.keyboard.press("Escape");
    check(role + " Escape restores focus", !await opened() && await focused(menu));
    await menu.click();
    await page.getByRole("main").focus();
    check(role + " closes when focus leaves", !await opened());
    await menu.click();
    await page.mouse.click(4, 90);
    check(role + " dismisses outside", !await opened());

    for (const [width, height] of [[320, 568], [640, 320], [768, 1024], [1152, 700], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      if (width >= 1152) await nav.getByRole("link", { name: workspace ? "Console" : "Pricing" }).waitFor();
      const header = page.locator(".shell-header");
      const hasMenu = await menu.isVisible();
      if (hasMenu) await menu.click();
      check(role + " fits " + width, await header.evaluate(node => {
        const panel = node.querySelector(".shell-menu-panel")?.getBoundingClientRect();
        return node.offsetHeight <= 80 && node.scrollWidth === node.clientWidth
          && (!panel || (panel.x >= 0 && panel.right <= innerWidth && panel.bottom <= innerHeight))
          && [...node.querySelectorAll("a,button,summary")].every(target => {
            const box = target.getBoundingClientRect();
            return box.width >= 44 && box.height >= 44;
          });
      }));
      if (hasMenu && width === 640) {
        const last = nav.locator("details a, details button").last();
        for (let i = 0; i < links.length + 2 && !await focused(last); i++) await page.keyboard.press("Tab");
        check(role + " landscape reaches the last action", await focused(last) && await last.evaluate(node => {
          const box = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }));
        await page.keyboard.press("Tab");
        check(role + " continues to the page after the last action", !await opened());
      } else if (hasMenu) {
        await page.keyboard.press("Escape");
      }
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    for (const [width, height] of [[1280, 720], [320, 568]]) {
      await page.setViewportSize({ width, height });
      await menu.click();
      check(role + " fits doubled text at " + width, await page.locator(".shell-header").evaluate(node => {
        const panel = node.querySelector(".shell-menu-panel");
        const box = panel.getBoundingClientRect();
        return box.bottom <= innerHeight && box.x >= 0 && box.right <= innerWidth
          && panel.scrollWidth === panel.clientWidth && node.scrollWidth === node.clientWidth;
      }));
      await page.keyboard.press("Escape");
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await app.close();
}
