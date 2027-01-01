import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

type Ledger = Pick<typeof prisma, "usageBudget" | "usageEvent" | "$queryRaw">;
export const pendingWrite = "memory.write.pending";
export const writeTimeoutMs = 60_000;

export async function getActiveBudget(workspaceId: string, db: Pick<typeof prisma, "usageBudget"> = prisma) {
  return db.usageBudget.findFirst({
    where: { workspaceId, active: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

function month(at: Date) {
  const year = at.getUTCFullYear();
  const index = at.getUTCMonth();
  return { gte: new Date(Date.UTC(year, index, 1)), lt: new Date(Date.UTC(year, index + 1, 1)) };
}

async function totals(workspaceId: string, db: Ledger, at: Date) {
  const createdAt = month(at);
  const where = { workspaceId, createdAt };
  // Older clients could record negative values. Never apply those as credits.
  // A stopped process can leave an in-flight write behind. Give its bounded
  // gateway request one extra timeout to settle, then ignore the orphan.
  const [tokens, cost] = await Promise.all([
    db.usageEvent.aggregate({
      where: {
        ...where, tokens: { gt: 0 },
        OR: [
          { source: null }, { source: { not: pendingWrite } },
          { createdAt: { gte: new Date(at.getTime() - 2 * writeTimeoutMs) } },
        ],
      },
      _sum: { tokens: true },
    }),
    db.usageEvent.aggregate({
      where: { ...where, costUsd: { gt: 0 } }, _sum: { costUsd: true }, _count: { costUsd: true },
    }),
  ]);
  return {
    summary: { periodStart: createdAt.gte, tokens: tokens._sum.tokens ?? 0, costUsd: cost._sum.costUsd ?? 0 },
    costs: cost._count.costUsd,
  };
}

export async function getUsageSummary(workspaceId: string, db: Ledger = prisma, at = new Date()) {
  return (await totals(workspaceId, db, at)).summary;
}

// SQLite sums floating-point values. Only pay for an exact decimal comparison
// at the rounding boundary. An epsilon must never grant extra spending room.
// Decimal precision spans the largest accepted whole amount and subnormal USD.
const Money = Prisma.Decimal.clone({ precision: 360 });

// Common reports are exact multiples of a hundred-millionth of a dollar.
// Reconstruct each value before using its integer units. This shortcut never
// rounds an unrepresentable amount or a large aggregate into the allowance.
async function exactUnits(db: Ledger, workspaceId: string, at: Date, count: number) {
  const bounds = month(at);
  const [row] = await db.$queryRaw<{ units: number; inexact: bigint; entries: bigint }[]>`
    SELECT COUNT(*) AS entries, TOTAL(ROUND(costUsd * 100000000.0)) AS units,
           COUNT(CASE WHEN costUsd > 1000000 OR ROUND(costUsd * 100000000.0) / 100000000.0 <> costUsd THEN 1 END) AS inexact
    FROM UsageEvent
    WHERE workspaceId = ${workspaceId} AND createdAt >= ${bounds.gte} AND createdAt < ${bounds.lt}
      AND costUsd > 0
  `;
  if (row && Number(row.entries) === count && Number(row.inexact) === 0 && Number.isSafeInteger(row.units)) {
    return new Money(row.units).div(100000000);
  }
  return null;
}

async function exceedsCost(
  db: Ledger, workspaceId: string, at: Date, sum: number, count: number, delta: number, limit: number,
) {
  const projected = sum + delta;
  if (limit <= 0 || count === 0 || !Number.isFinite(projected)) return projected > limit;
  const margin = (count + 1) * Number.EPSILON * Math.max(limit, projected) + Number.MIN_VALUE;
  if (Math.abs(projected - limit) > margin) return projected > limit;
  if (count === 1) return new Money(sum).plus(delta).gt(limit);

  const exact = await exactUnits(db, workspaceId, at, count);
  if (exact) return exact.plus(delta).gt(limit);
  let total = new Money(delta);
  let after = 0;
  for (;;) {
    const groups = await db.usageEvent.groupBy({
      by: ["costUsd"],
      where: { workspaceId, createdAt: month(at), costUsd: { gt: after } },
      orderBy: { costUsd: "asc" }, take: 512,
      _count: { costUsd: true },
    });
    for (const row of groups) {
      if (row.costUsd === null || row.costUsd <= after) throw new Error("Invalid cost aggregate");
      after = row.costUsd;
      total = total.plus(new Money(after).times(row._count.costUsd));
      if (total.gt(limit)) return true;
    }
    if (groups.length < 512) return false;
  }
}

export async function checkUsageLimits(
  workspaceId: string,
  delta?: { tokens?: number | null; costUsd?: number | null },
  db: Ledger = prisma,
  at = new Date(),
) {
  const budget = await getActiveBudget(workspaceId, db);
  if (!budget || (budget.tokenLimit === null && budget.costLimitUsd === null)) {
    return { ok: true, budget, summary: null } as const;
  }
  const { summary, costs } = await totals(workspaceId, db, at);
  const tokens = Math.max(delta?.tokens ?? 0, 0);
  const cost = Math.max(delta?.costUsd ?? 0, 0);
  if (budget.tokenLimit !== null && summary.tokens + tokens > budget.tokenLimit) {
    return { ok: false, budget, summary, reason: "Token budget exceeded" } as const;
  }
  if (budget.costLimitUsd !== null &&
      await exceedsCost(db, workspaceId, at, summary.costUsd, costs, cost, budget.costLimitUsd)) {
    return { ok: false, budget, summary, reason: "Cost budget exceeded" } as const;
  }
  return { ok: true, budget, summary } as const;
}
