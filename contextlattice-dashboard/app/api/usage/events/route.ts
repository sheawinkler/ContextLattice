import { getDashboardSession } from "@/lib/dashboardSession";
import { recordUsageEvent } from "@/lib/usage/events";
import { pendingWrite } from "@/lib/usage/budgets";
import { readUsageAmounts } from "@/lib/usage/budgetLimits";
import { extractApiKey, authenticateApiKey, hasScope } from "@/lib/auth/apiKeys";
import { ensureWorkspaceActive, requireActiveWorkspaceId } from "@/lib/workspace";

export async function POST(request: Request) {
  const rawKey = extractApiKey(request);
  const session = await getDashboardSession();

  let workspaceId: string | null = null;
  let userId: string | null = null;

  try {
    if (rawKey) {
      const record = await authenticateApiKey(rawKey);
      if (!record) {
        return Response.json({ ok: false, error: "Invalid API key" }, { status: 401 });
      }
      if (!hasScope(record.scopes, "usage:write")) {
        return Response.json(
          { ok: false, error: "Missing scope: usage:write" },
          { status: 403 },
        );
      }
      await ensureWorkspaceActive(record.workspaceId);
      workspaceId = record.workspaceId;
    } else if (session?.user?.id) {
      workspaceId = await requireActiveWorkspaceId(session.user.id);
      userId = session.user.id;
    } else {
      return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
  } catch (err: any) {
    return Response.json(
      { ok: false, error: err?.message || "Workspace unavailable" },
      { status: 403 },
    );
  }

  const body = await request.json().catch(() => null);
  const amounts = readUsageAmounts(body);
  const source = body?.source ?? null;
  if (!amounts || (source !== null && typeof source !== "string") || source === pendingWrite) {
    return Response.json({ ok: false, error: "Provide non-negative usage amounts and a valid source." }, { status: 400 });
  }
  const { tokens, costUsd } = amounts;
  const tokenThreshold = Number(process.env.USAGE_ANOMALY_TOKEN_THRESHOLD || "0");
  const costThreshold = Number(process.env.USAGE_ANOMALY_COST_THRESHOLD || "0");
  const anomaly = (tokenThreshold > 0 && (tokens ?? 0) >= tokenThreshold) ||
    (costThreshold > 0 && (costUsd ?? 0) >= costThreshold);

  try {
    const result = await recordUsageEvent({
      workspaceId, userId, source, tokens, costUsd,
      model: body.model ? String(body.model) : null,
      metadata: body.metadata ? JSON.stringify(body.metadata) : null,
    }, anomaly);
    if (!result.ok) return Response.json({ ok: false, error: result.reason }, { status: 402 });
    return Response.json({ ok: true, summary: result.summary });
  } catch {
    return Response.json({ ok: false, error: "Could not record usage." }, { status: 503 });
  }
}
