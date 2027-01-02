import { NextResponse } from "next/server";
import { packetTopicMatches, topicIssue } from "@/lib/packetQuestion";
import { fetchOrchestrator } from "@/lib/orchestrator";

const MAX_BODY_CHARS = 16 * 1024;

function boundedText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

export async function POST(request: Request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) {
    return NextResponse.json({ ok: false, error: "request_too_large" }, { status: 413 });
  }

  let incoming: Record<string, unknown>;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ ok: false, error: "json_object_required" }, { status: 400 });
    }
    incoming = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const query = boundedText(incoming.query, 1600);
  if (!query) {
    return NextResponse.json({ ok: false, error: "query_required" }, { status: 400 });
  }
  const project = typeof incoming.project === "string" ? incoming.project.trim() : "";
  if (!project || /^(all|__all__)$/i.test(project)) {
    return NextResponse.json({ ok: false, error: "single_project_required" }, { status: 400 });
  }
  if (Buffer.byteLength(project) > 120 || Buffer.byteLength(String(incoming.query).trim()) > 1600) {
    return NextResponse.json({ ok: false, error: "project_or_query_too_long" }, { status: 400 });
  }
  const topic = incoming.topic_path === undefined ? "" : incoming.topic_path;
  if (typeof topic !== "string" || (topic && topicIssue(topic))) {
    return NextResponse.json({ ok: false, error: "invalid_packet_topic" }, { status: 400 });
  }
  const target = boundedInt(incoming.target_context_pack_tokens, 2000, 512, 4000);
  const hard = boundedInt(incoming.hard_limit_tokens, 4000, target, 4000);
  const payload = {
    query,
    project,
    topic_path: topic,
    retrieval_mode: ["fast", "balanced", "deep"].includes(boundedText(incoming.retrieval_mode, 16))
      ? boundedText(incoming.retrieval_mode, 16)
      : "balanced",
    output_mode: "agent_packet.v1",
    target_context_pack_tokens: target,
    hard_limit_tokens: hard,
  };

  try {
    const response = await fetchOrchestrator("/memory/synthesis-pack/v2", {
      method: "POST",
      body: JSON.stringify(payload),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 280);
      return NextResponse.json(
        { ok: false, error: "agent_packet_unavailable", detail },
        { status: response.status >= 400 && response.status < 500 ? response.status : 502 },
      );
    }
    const packet = await response.json();
    if (packet?.schema_id === "agent_packet.v1" && packet.ok === true &&
        packet.project === payload.project && packet.token_budget?.query_shortened === true) {
      return NextResponse.json({ ok: false, error: "query_shortened" }, { status: 422 });
    }
    if (packet?.schema_id !== "agent_packet.v1" || packet.ok !== true ||
        packet.project !== payload.project || packet.query !== payload.query) {
      return NextResponse.json({ ok: false, error: "invalid_agent_packet_contract" }, { status: 502 });
    }
    if (!packetTopicMatches(packet, payload.project, topic)) {
      return NextResponse.json({ ok: false, error: "topic_not_confirmed" }, { status: 502 });
    }
    return NextResponse.json(packet, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "agent_packet_unavailable", detail: error instanceof Error ? error.message : String(error) },
      { status: 502 },
    );
  }
}
