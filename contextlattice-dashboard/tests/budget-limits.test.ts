import test from "node:test";
import assert from "node:assert/strict";

test("budget edits preserve zero, sub-cent values and explicit removals", () => {
  const { parseBudgetDraft, decimalAmount, sameLimits, removedLimits } = require("../lib/usage/budgetLimits");
  const saved = { tokenLimit: 0, costLimitUsd: 0.00000025 };
  assert.deepEqual(parseBudgetDraft("0", "0.00000025").limits, saved);
  assert.equal(decimalAmount(saved.costLimitUsd), "0.00000025");
  assert.equal(sameLimits(saved, parseBudgetDraft("00", "00.000000250").limits), true);
  assert.deepEqual(removedLimits(saved, parseBudgetDraft("", "0").limits), ["token"]);
  assert.deepEqual(removedLimits(saved, parseBudgetDraft("", "").limits), ["token", "cost"]);
  assert.deepEqual(removedLimits(null, parseBudgetDraft("", "").limits), []);
  assert.deepEqual(parseBudgetDraft("2147483647", ".25").limits, { tokenLimit: 2147483647, costLimitUsd: 0.25 });
});

test("a failed conversion cannot masquerade as removing a cap", () => {
  const { parseBudgetDraft, isBudgetLimits, isSavedBudget } = require("../lib/usage/budgetLimits");
  const valid = { id: "revision", workspaceId: "a", tokenLimit: 0, costLimitUsd: 100 };
  for (const text of [" ", "-1", "1.2", "1e4", "10,000", "2147483648"]) {
    assert.equal(parseBudgetDraft(text, "9").field, "tokens");
  }
  for (const text of ["NaN", "Infinity", " ", "-1", "$4", "1e9", "1.2.3", "1,000", "1.0000000000000000001"]) {
    assert.equal(parseBudgetDraft("2", text).field, "cost");
  }
  for (const value of [null, {}, { tokenLimit: 10 }, { costLimitUsd: 75 }, { ...valid, tokenLimit: 0.5 },
    { ...valid, costLimitUsd: Infinity }, { ...valid, costLimitUsd: "5" }, { ...valid, tokenLimit: -1 }]) {
    assert.equal(isBudgetLimits(value), false);
  }
  assert.equal(isSavedBudget(valid, "a"), true);
  assert.equal(isSavedBudget(valid, "b"), false);
});

test("usage reports never turn invalid values into credits or free events", () => {
  const { readUsageAmounts } = require("../lib/usage/budgetLimits");
  assert.deepEqual(readUsageAmounts({ tokens: 0, costUsd: 0 }), { tokens: 0, costUsd: 0 });
  assert.deepEqual(readUsageAmounts({ tokens: "30", costUsd: "0.25" }), { tokens: 30, costUsd: 0.25 });
  assert.deepEqual(readUsageAmounts({ costUsd: 0.00000008 }), { tokens: null, costUsd: 0.00000008 });
  assert.deepEqual(readUsageAmounts({ tokens: 123 }), { tokens: 123, costUsd: null });
  for (const row of [undefined, null, 4, [], {}, { tokens: null }, { tokens: 2, costUsd: -5 },
    { tokens: false }, { tokens: 0.25 }, { tokens: 2147483648 }, { tokens: "" }, { costUsd: " " },
    { tokens: "4", costUsd: "unknown" }, { tokens: -1 }, { costUsd: Infinity }]) {
    assert.equal(readUsageAmounts(row), null);
  }
});
