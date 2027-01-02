import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { ALL_PLANS, planHighlights, planSelectionHref } from "../lib/billing/plans";
import { sanitizeCallbackUrl } from "../lib/callback-url";
import { priceForInterval } from "../components/PlanComparison";
import PricingPage from "../app/pricing/page";

test("paid highlights describe included differences, not the free baseline", () => {
  const free = ALL_PLANS.find((plan) => !plan.paid)!;
  assert.deepEqual(planHighlights(free), free.features.slice(0, 6));
  for (const plan of ALL_PLANS.filter((entry) => entry.paid)) {
    const highlights = planHighlights(plan);
    assert.ok(highlights.length > 0 && highlights.length <= 6);
    assert.equal(new Set(highlights).size, highlights.length);
    for (const value of highlights) {
      assert.ok(plan.features.includes(value));
      assert.ok(!free.features.includes(value));
    }
  }
});

test("plan choice survives public pricing and sanitized hosted-login callback", () => {
  for (const id of ["starter", "team", "operator"]) {
    assert.equal(planSelectionHref(id, false), `https://contextlattice.io/premium.html#plan-${id}`);
    const billing = planSelectionHref(id, true);
    assert.equal(billing, `/billing?plan=${id}`);
    const login = new URL("/auth/login", "https://app.contextlattice.io");
    login.searchParams.set("callbackUrl", billing);
    assert.equal(sanitizeCallbackUrl(login.searchParams.get("callbackUrl")), billing);
  }
  assert.equal(planSelectionHref("free", true), "/downloads");
  for (const hosted of [false, true]) {
    assert.equal(planSelectionHref("enterprise", hosted), "https://contextlattice.io/premium.html#plan-enterprise");
  }
  for (const invalid of ["", "unknown", "//evil.invalid", "starter&next=https://evil.invalid"]) {
    assert.equal(planSelectionHref(invalid, true), "/pricing");
    assert.equal(planSelectionHref(invalid, false), "/pricing");
  }
  assert.equal(sanitizeCallbackUrl("https://evil.invalid/billing?plan=team"), "/console");
});

test("account-free pricing renders selected hosted links without a local billing dependency", () => {
  const before = process.env.AUTH_REQUIRED;
  try {
    delete process.env.AUTH_REQUIRED;
    const html = renderToStaticMarkup(PricingPage());
    for (const id of ["starter", "team", "operator"]) {
      assert.ok(html.includes(`href="https://contextlattice.io/premium.html#plan-${id}"`));
    }
    assert.equal(html.includes('href="/billing'), false);
    assert.ok(html.includes('href="https://github.com/sheawinkler/ContextLattice/releases/latest"'));
    assert.ok(html.includes("Get the local CLI"));
    assert.equal(html.includes("Local CLI · v"), false);
    assert.ok(html.includes("1 included seat"));
    assert.ok(html.includes("5 included seats"));
    assert.equal(html.includes("+ 8 governed capabilities"), false);
  } finally {
    if (before === undefined) delete process.env.AUTH_REQUIRED;
    else process.env.AUTH_REQUIRED = before;
  }
});

test("interval comparison uses plan totals and preserves the selected paid destination", () => {
  const offers = ALL_PLANS.filter((p) => p.paid && p.purchasable);
  for (const plan of offers) {
    const monthly = priceForInterval(plan, false, true);
    const annual = priceForInterval(plan, true, true);
    assert.equal(monthly.amount, plan.monthly);
    assert.equal(annual.amount, plan.annual);
    assert.equal(annual.savings, 12 * plan.monthly! - plan.annual!);
    assert.equal(monthly.href, planSelectionHref(plan.id, true));
    assert.equal(annual.href, monthly.href + "&interval=annual");
    const publicAnnual = new URL(priceForInterval(plan, true, false).href);
    assert.equal(publicAnnual.origin + publicAnnual.pathname, "https://contextlattice.io/premium.html");
    assert.equal(publicAnnual.search, "?interval=annual");
    assert.equal(publicAnnual.hash, "#plan-" + plan.id);
    assert.equal(priceForInterval(plan, false, false).href, planSelectionHref(plan.id, false));
  }
  const html = renderToStaticMarkup(PricingPage());
  assert.ok(html.includes("Billing interval"));
  assert.ok(html.includes("Up to 5 projects"));
  assert.equal((html.match(/<summary>/g) || []).length, ALL_PLANS.length);
  for (const plan of ALL_PLANS.filter((p) => !p.purchasable)) {
    const offer = priceForInterval(plan, true, true);
    assert.equal(offer.savings, 0);
    assert.equal(offer.href, planSelectionHref(plan.id, true));
    assert.equal(planSelectionHref(plan.id, false, "annual"), planSelectionHref(plan.id, false));
    assert.equal(planSelectionHref(plan.id, true, "annual"), offer.href);
  }
});
