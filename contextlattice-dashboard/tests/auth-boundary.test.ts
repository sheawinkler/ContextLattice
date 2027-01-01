import test from "node:test";
import assert from "node:assert/strict";

import { accountMode, signInIssue, signInOptions } from "../lib/signInOptions";
import { dashboardAuthRequired } from "../lib/authMode";
import { GET as authGET } from "../app/api/auth/[...nextauth]/route";
import { endpointTargetsForMode } from "../lib/endpointCatalog";
import { currentNavLink, shellNavLinks } from "../components/ShellNav";

test("navigation marks only the current page or a containing route", () => {
  assert.equal(currentNavLink("/console", "/console/"), "page");
  assert.equal(currentNavLink("/settings", "/settings/team"), "location");
  assert.equal(currentNavLink("/legal/terms", "/legal/privacy"), "location");
  assert.equal(currentNavLink("/pricing", "/pricing-guide"), undefined);
  assert.equal(currentNavLink("/legal/terms", "/legality"), undefined);
  assert.equal(shellNavLinks(true, false).some((item) => item.href === "/setup"), false);
  for (const auth of [true, false]) {
    const links = shellNavLinks(auth, true).map((item) => item.href);
    assert.ok(links.includes("/setup"));
    assert.ok(!links.includes("/billing"));
    assert.equal(new Set(links).size, links.length);
  }
});

test("dashboard auth is disabled by default for local OSS mode", async () => {
  assert.equal(dashboardAuthRequired(), false);

  const response = await authGET(
    new Request("http://127.0.0.1:3000/api/auth/session"),
    {},
  );
  assert.equal(response.status, 404);

  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, "auth_disabled");
  assert.equal(body.authRequired, false);
});

test("dashboard auth requires explicit hosted opt-in", () => {
  const previous = process.env.AUTH_REQUIRED;
  process.env.AUTH_REQUIRED = "true";
  try {
    assert.equal(dashboardAuthRequired(), true);
  } finally {
    if (previous === undefined) {
      delete process.env.AUTH_REQUIRED;
    } else {
      process.env.AUTH_REQUIRED = previous;
    }
  }
});

test("runtime status probes respect local and hosted product boundaries", () => {
  const localPaths = endpointTargetsForMode("local").map((target) => target.path);
  const hostedPaths = endpointTargetsForMode("hosted").map((target) => target.path);

  assert.equal(localPaths.includes("/api/workspace/current"), false);
  assert.equal(hostedPaths.includes("/api/workspace/current"), true);
  assert.equal(localPaths.includes("/api/health"), true);
  assert.equal(hostedPaths.includes("/api/health"), true);
});

test("account pages distinguish local, hosted and unavailable runtime modes", () => {
  assert.equal(accountMode({ ok: true, authRequired: true }), true);
  assert.equal(accountMode({ ok: true, authRequired: false }), false);
  for (const invalid of [undefined, null, [], {}, { ok: false, authRequired: false }, { authRequired: "yes" }]) {
    assert.equal(accountMode(invalid), "unavailable");
  }
});

test("social sign-in offers only named OAuth providers from a valid response", () => {
  const github = { id: "github", name: "GitHub", type: "oauth" };
  assert.deepEqual(signInOptions({
    credentials: { id: "credentials", name: "Email", type: "credentials" },
    github, missing: { name: "Incomplete" }, different: github, invalid: false, other: null,
  }), [{ id: "github", name: "GitHub" }]);
  for (const body of [null, [github], { ok: false, error: "auth_disabled", authRequired: false }]) {
    assert.deepEqual(signInOptions(body), []);
  }
});

test("only confirmed credential sign-in permits navigation", () => {
  assert.equal(signInIssue({ ok: true }), "");
  for (const result of [null, undefined, {}, { ok: false }, { ok: true, error: "invalid" }]) {
    assert.ok(signInIssue(result));
  }
  assert.match(signInIssue({ error: "EMAIL_NOT_VERIFIED" }), /Verify/);
  assert.match(signInIssue({ error: "RATE_LIMITED" }), /later/);
  assert.doesNotMatch(signInIssue({ error: "internal service exception" }), /internal/);
});
