import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { checkUsageLimits, getUsageSummary, pendingWrite } from "./budgets";

export function estimateTokensFromText(content: string) {
  const trimmed = content.trim();
  if (!trimmed) return 0;
  return Math.ceil(trimmed.length / 4);
}

type Usage = {
  workspaceId: string;
  userId?: string | null;
  source?: string | null;
  model?: string | null;
  tokens?: number | null;
  costUsd?: number | null;
  metadata?: string | null;
};

// Serialize the decision and insertion on the same SQLite connection. Never
// hold this transaction open across a gateway call.
async function admit(input: Usage, report: boolean, anomaly = false) {
  return prisma.$transaction(async (tx) => {
    const at = new Date();
    const { workspaceId, userId, tokens, costUsd, model, source } = input;
    let before;
    if (process.env.ENFORCE_BUDGETS !== "false") {
      const limits = await checkUsageLimits(workspaceId, { tokens, costUsd }, tx, at);
      if (!limits.ok) return { ok: false, reason: limits.reason } as const;
      before = limits.summary;
    }
    const event = await tx.usageEvent.create({ data: { ...input, createdAt: at }, select: { id: true } });
    if (anomaly) {
      await tx.auditLog.create({
        data: {
          workspaceId, userId, action: "usage.anomaly", targetType: "usage_event", targetId: event.id,
          metadata: JSON.stringify({ tokens, costUsd, model, source }),
        },
      });
    }
    let summary = null;
    if (report) {
      // The admission snapshot is from this transaction and this same UTC month.
      summary = before ? {
        periodStart: before.periodStart,
        tokens: before.tokens + (tokens ?? 0),
        costUsd: new Prisma.Decimal(before.costUsd).plus(costUsd ?? 0).toNumber(),
      } : await getUsageSummary(workspaceId, tx, at);
    }
    return { ok: true, id: event.id, summary } as const;
  });
}

export function recordUsageEvent(input: Usage, anomaly: boolean) {
  if (input.source === pendingWrite) throw new Error("Reserved usage source");
  return admit(input, true, anomaly);
}

export function reserveMemoryWrite(input: Pick<Usage, "workspaceId" | "userId" | "metadata"> & { tokens: number }) {
  return admit({ ...input, source: pendingWrite }, false);
}

export async function settleMemoryWrite(workspaceId: string, id: string, accepted: boolean) {
  const where = { id, workspaceId, source: pendingWrite };
  if (!accepted) {
    await prisma.usageEvent.deleteMany({ where });
    return;
  }
  const result = await prisma.usageEvent.updateMany({ where, data: { source: "memory.write" } });
  if (result.count !== 1) throw new Error("Missing memory write reservation");
}
