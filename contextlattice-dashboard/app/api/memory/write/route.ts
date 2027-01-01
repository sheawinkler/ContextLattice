import { NextResponse } from "next/server";
import { getDashboardSession } from "@/lib/dashboardSession";
import { callOrchestrator } from "@/lib/orchestrator";
import { extractApiKey, authenticateApiKey, hasScope } from "@/lib/auth/apiKeys";
import { ensureWorkspaceActive, requireActiveWorkspaceId } from "@/lib/workspace";
import { writeTimeoutMs } from "@/lib/usage/budgets";
import { estimateTokensFromText, reserveMemoryWrite, settleMemoryWrite } from "@/lib/usage/events";
import { recordAuditLog } from "@/lib/audit";

export async function POST(request: Request) {
  const session = await getDashboardSession();
  const rawKey = extractApiKey(request);
  let workspaceId: string | null = null;
  let userId: string | null = null;

  try {
    if (rawKey) {
      const key = await authenticateApiKey(rawKey);
      if (!key) {
        return NextResponse.json({ ok: false, error: "Invalid API key" }, { status: 401 });
      }
      if (!hasScope(key.scopes, "memory:write")) {
        return NextResponse.json(
          { ok: false, error: "Missing scope: memory:write" },
          { status: 403 },
        );
      }
      await ensureWorkspaceActive(key.workspaceId);
      workspaceId = key.workspaceId;
    } else if (session?.user?.id) {
      workspaceId = await requireActiveWorkspaceId(session.user.id);
      userId = session.user.id;
    } else {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Workspace unavailable" },
      { status: 403 },
    );
  }

  const body = await request.json().catch(() => null);
  const projectName = String(body?.projectName || "").trim();
  if (!projectName) {
    return NextResponse.json({ ok: false, error: "projectName is required" }, { status: 400 });
  }
  const content = typeof body?.content === "string" ? body.content : "";
  const tokens = estimateTokensFromText(content);

  const metadata = JSON.stringify({ project: projectName, file: body?.fileName, bytes: Buffer.byteLength(content) });
  let admission;
  try {
    admission = await reserveMemoryWrite({ workspaceId, userId, tokens, metadata });
  } catch {
    return NextResponse.json({ ok: false, error: "Could not reserve usage for the write." }, { status: 503 });
  }
  if (!admission.ok) {
    return NextResponse.json({ ok: false, error: admission.reason }, { status: 402 });
  }

  let data;
  try {
    data = await callOrchestrator("/memory/write", {
      method: "POST", signal: AbortSignal.timeout(writeTimeoutMs),
      body: JSON.stringify(body),
      headers: { "x-request-id": request.headers.get("x-request-id") || crypto.randomUUID() },
    });
  } catch {
    // The remote outcome can be unknown. A failed request must not leave an
    // indefinite local hold, and clients should check before retrying.
    data = null;
  }
  const accepted = data?.ok === true;
  try {
    await settleMemoryWrite(workspaceId, admission.id, accepted);
    if (accepted && process.env.AUDIT_MEMORY_WRITES === "true") {
      await recordAuditLog({ workspaceId, userId, action: "memory.write", targetType: "memory", metadata });
    }
  } catch {
    if (accepted) {
      return NextResponse.json({ ...data, usageWarning: "Write accepted. Check usage and audit records before retrying." });
    }
  }
  if (!accepted) {
    return NextResponse.json(
      { ok: false, error: "Memory write unconfirmed. Check the destination before retrying." }, { status: 502 },
    );
  }
  return NextResponse.json(data);
}
