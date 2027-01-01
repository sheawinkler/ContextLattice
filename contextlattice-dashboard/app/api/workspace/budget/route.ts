import { getDashboardSession } from "@/lib/dashboardSession";
import { prisma } from "@/lib/db";
import { getActiveBudget, getUsageSummary } from "@/lib/usage/budgets";
import { isBudgetLimits, removedLimits, sameLimits } from "@/lib/usage/budgetLimits";

function failure(status: number, error: string) {
  return Response.json({ ok: false, error }, { status });
}

// Use the same primary membership as the current-workspace endpoint.
async function primary(userId: string, db: Pick<typeof prisma, "workspaceMember"> = prisma) {
  const membership = await db.workspaceMember.findFirst({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: { role: true, workspaceId: true, workspace: { select: { status: true } } },
  });
  if (membership?.workspace.status !== "active" || !["owner", "admin"].includes(membership.role)) return null;
  return membership.workspaceId;
}

async function operator() {
  const userId = (await getDashboardSession())?.user?.id;
  if (!userId) return failure(401, "Unauthorized");
  const workspaceId = await primary(userId);
  if (!workspaceId) return failure(403, "Workspace owner or admin access is required.");
  return { userId, workspaceId };
}

export async function GET() {
  const access = await operator();
  if (access instanceof Response) return access;
  const { workspaceId } = access;
  const [budget, usage] = await Promise.all([
    getActiveBudget(workspaceId), getUsageSummary(workspaceId),
  ]);
  return Response.json({
    ok: true, workspaceId, budget, usage, canEdit: true, enforced: process.env.ENFORCE_BUDGETS !== "false",
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return failure(415, "Budget edits require JSON.");
  }
  if (request.headers.get("sec-fetch-site") === "cross-site") return failure(403, "Use the workspace dashboard.");
  const access = await operator();
  if (access instanceof Response) return access;
  const { workspaceId, userId } = access;
  const body = await request.json().catch(() => null);
  if (!isBudgetLimits(body) || !("workspaceId" in body) || typeof body.workspaceId !== "string" ||
      !("expectedBudgetId" in body) ||
      !(body.expectedBudgetId === null || (typeof body.expectedBudgetId === "string" && body.expectedBudgetId))) {
    return failure(400, "Reload the current budget and submit both limits as non-negative amounts or null.");
  }
  if (workspaceId !== body.workspaceId) return failure(409, "The active workspace changed. Reload settings.");
  const { tokenLimit, costLimitUsd, expectedBudgetId } = body;
  const confirmed = "confirmRemoval" in body && body.confirmRemoval === true;
  try {
    return await prisma.$transaction(async (tx) => {
      if (await primary(userId, tx) !== workspaceId) return failure(403, "Workspace access changed. Reload settings.");
      const current = await getActiveBudget(workspaceId, tx);
      if ((current?.id ?? null) !== expectedBudgetId) {
        return failure(409, "The budget changed. Reload the latest limits before saving.");
      }
      if (removedLimits(current, body).length && !confirmed) {
        return failure(400, "Confirm the removal of existing limits.");
      }
      if (sameLimits(current, body)) {
        return Response.json({ ok: true, workspaceId, budget: current, changed: false });
      }
      await tx.usageBudget.updateMany({ where: { workspaceId, active: true }, data: { active: false } });
      const budget = await tx.usageBudget.create({ data: { workspaceId, tokenLimit, costLimitUsd } });
      await tx.auditLog.create({
        data: {
          workspaceId, userId, action: "budget.create", targetType: "usage_budget", targetId: budget.id,
          metadata: JSON.stringify({ tokenLimit, costLimitUsd, previousBudgetId: expectedBudgetId }),
        },
      });
      return Response.json({ ok: true, workspaceId, budget, changed: true });
    });
  } catch {
    return failure(503, "The budget update could not be confirmed. Reload the current limits.");
  }
}
