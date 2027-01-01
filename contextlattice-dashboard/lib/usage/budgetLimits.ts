export type BudgetLimits = { tokenLimit: number | null; costLimitUsd: number | null };
export type SavedBudget = BudgetLimits & { workspaceId: string; id: string };

export function validTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
}

export function validCost(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

// Null is an explicit request. A missing field, a string or a failed conversion is never a removal.
export function isBudgetLimits(value: unknown): value is BudgetLimits {
  if (!value || typeof value !== "object" || !("tokenLimit" in value) || !("costLimitUsd" in value)) return false;
  return (value.tokenLimit === null || validTokenCount(value.tokenLimit)) &&
    (value.costLimitUsd === null || validCost(value.costLimitUsd));
}

export function isSavedBudget(value: unknown, workspaceId: string): value is SavedBudget {
  return isBudgetLimits(value) && "workspaceId" in value && value.workspaceId === workspaceId &&
    "id" in value && typeof value.id === "string" && value.id.length > 0;
}

// Preserve sub-cent limits, even when the shortest JS representation uses an exponent.
export function decimalAmount(amount: number): string {
  const [amountText, exponent] = String(amount).split("e-");
  if (!exponent) return amountText;
  return "0." + "0".repeat(Number(exponent) - 1) + amountText.replace(".", "");
}

export function parseBudgetDraft(tokens: string, dollars: string) {
  const tokenLimit = tokens === "" ? null : Number(tokens);
  if (tokenLimit !== null && (!/^\d+$/.test(tokens) || !validTokenCount(tokenLimit))) {
    return { error: "Enter a whole token limit from 0 to 2,147,483,647.", field: "tokens" } as const;
  }
  const costLimitUsd = dollars === "" ? null : Number(dollars);
  if (costLimitUsd !== null) {
    const [whole, part = ""] = dollars.split(".");
    const fraction = part.replace(/0+$/, "");
    const normalized = (whole.replace(/^0+/, "") || "0") + (fraction ? "." + fraction : "");
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(dollars) || !validCost(costLimitUsd) ||
        normalized !== decimalAmount(costLimitUsd)) {
      return { error: "Enter a non-negative USD amount using digits and a decimal point.", field: "cost" } as const;
    }
  }
  return { limits: { tokenLimit, costLimitUsd } } as const;
}

export function sameLimits(budget: BudgetLimits | null, next: BudgetLimits) {
  return (budget?.tokenLimit ?? null) === next.tokenLimit &&
    (budget?.costLimitUsd ?? null) === next.costLimitUsd;
}

export function removedLimits(budget: BudgetLimits | null, next: BudgetLimits) {
  const removed: string[] = [];
  if (budget?.tokenLimit != null && next.tokenLimit === null) removed.push("token");
  if (budget?.costLimitUsd != null && next.costLimitUsd === null) removed.push("cost");
  return removed;
}

export function readUsageAmounts(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { tokens, costUsd } = value as { tokens?: unknown; costUsd?: unknown };
  if (tokens == null && costUsd == null) return null;
  // Older clients send decimal strings. An empty, signed or malformed amount
  // cannot count as an absent dimension or subtract from previous usage.
  if (tokens != null && !validTokenCount(tokens) && !(typeof tokens === "string" && tokens.length)) return null;
  if (costUsd != null && !validCost(costUsd) && !(typeof costUsd === "string" && costUsd.length)) return null;
  const parsed = parseBudgetDraft(
    String(tokens ?? ""),
    typeof costUsd === "number" ? decimalAmount(costUsd) : String(costUsd ?? ""),
  );
  if (!parsed.limits) return null;
  return { tokens: parsed.limits.tokenLimit, costUsd: parsed.limits.costLimitUsd };
}
