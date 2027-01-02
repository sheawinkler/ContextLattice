import { asArray, asRecord, toText } from "./dashboardMetrics";
import { packetFailure, packetTopicMatches } from "./packetQuestion";

export type Verdict = "act" | "verify" | "abstain";

export function packetCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

const list = (values: unknown) => asArray(values).map(toText).filter(Boolean);

function packetRow(raw: unknown) {
  const row = asRecord(raw);
  const proof = asRecord(row.proof);
  const citation = toText(row.citation);
  const refs = [...asArray(proof.support), ...asArray(proof.opposition)].map(asRecord);
  const support = asArray(proof.support).map((item) => {
    const ref = asRecord(item);
    return toText(ref.ref_id) || toText(ref.ref_id_sha256);
  });
  const temporal = toText(proof.temporal_state);
  const opposition = asArray(proof.opposition).map((item) => {
    const ref = asRecord(item);
    return {
      source: toText(ref.ref_id) || toText(ref.ref_id_sha256),
      status: toText(ref.status),
      historical: ref.historical === true || ref.role === "historical_opposition" ||
        ref.role === "temporally_invalid_opposition",
    };
  });
  return {
    text: toText(row.text),
    topic: toText(row.topic_path),
    citation,
    otherSources: [...new Set(support.filter((source) => source && source !== citation))],
    projects: [toText(row.project), ...refs.map((ref) => toText(ref.project))].filter(Boolean),
    temporal,
    inactive: Boolean(temporal && !["active", "current"].includes(temporal)),
    shortened: refs.some((ref) => ref.detail_omitted === true),
    status: toText(proof.status),
    gaps: list(proof.missing_proof),
    opposition,
    omitted: proof.detail_omitted === true || ["support_omitted", "opposition_omitted", "missing_proof_omitted"]
      .some((key) => (packetCount(proof[key]) ?? 0) > 0),
    relevance: typeof row.relevance === "number" && row.relevance >= 0 && row.relevance <= 1
      ? Math.round(row.relevance * 100) : null,
  };
}

type ReviewRow = ReturnType<typeof packetRow>;
type Passage = {
  row: ReviewRow;
  matches: { rank: number; text: string; relevance: number | null }[];
};

// Only combine complete excerpts that point at one explicit source with the
// same proof and revision. Keep every time field, gap and source identifier.
// A sentence and its parent may have different scores and claim labels.
function passageKey(row: ReviewRow, raw: unknown) {
  // Longer legacy rows remain fully visible. Only compact quotes (at
  // most 360 UTF-8 bytes from the gateway) need the containment check.
  if (!row.citation || !row.text || row.text.length > 360 || row.omitted || row.opposition.length ||
      !["supported", "supported_with_limits"].includes(row.status)) return null;
  const entry = asRecord(raw);
  const proof = asRecord(entry.proof);
  const support = asArray(proof.support);
  if (support.length !== 1) return null;
  const ref = asRecord(support[0]);
  if ((ref.ref_id || ref.ref_id_sha256) !== row.citation) return null;
  return JSON.stringify([
    { ...entry, rank: undefined, score: undefined, relevance: undefined,
      text: undefined, kind: undefined, proof: undefined },
    { ...proof, claim_id: undefined, support: undefined },
    { ...ref, kind: undefined, excerpt: undefined },
  ]);
}

function coversText(passage: string, excerpt: string) {
  if (passage === excerpt) return true;
  if (!excerpt || passage.length <= excerpt.length) return false;
  for (let start = passage.indexOf(excerpt); start >= 0; start = passage.indexOf(excerpt, start + 1)) {
    const end = start + excerpt.length;
    if (start && !/(?:\p{Sentence_Terminal}\s+|[。！？]\s*)$/u.test(passage.slice(0, start))) continue;
    if (end === passage.length || /[。！？]$/u.test(excerpt) ||
        (/\p{Sentence_Terminal}$/u.test(excerpt) && /\s/u.test(passage[end]))) return true;
  }
  return false;
}

// The verdict and completeness checks always use the original rows. For
// reading and copying, let the first match determine the display order.
// Never join fragments to invent a longer quote.
function groupPassages(rows: ReviewRow[], entries: unknown[]): Passage[] {
  const keys = rows.map((row, i) => passageKey(row, entries[i]));
  const groups = new Map<number, Passage>();
  const covers = rows.map((outer, i) => rows.map((inner, j) => i === j ||
    (keys[i] !== null && keys[i] === keys[j] && coversText(outer.text, inner.text))));
  rows.forEach((row, index) => {
    const candidates = rows.map((_, i) => i).filter((i) => covers[i][index]);
    // A shared sentence may occur in two different longer passages. In
    // that case keep it separate instead of assigning it to either one.
    const owner = candidates.find((i) => candidates.every((j) => covers[i][j])) ??
      candidates.find((i) => rows[i].text === row.text) ?? index;
    const group: Passage = groups.get(owner) ?? { row: rows[owner], matches: [] };
    group.matches.push({ rank: index + 1, text: row.text, relevance: row.relevance });
    groups.set(owner, group);
  });
  return Array.from(groups.values());
}

// Older gateways may return an action alongside incomplete evidence.
// Narrow the decision for display and copy without changing the source.
export function reviewPacket(raw: unknown) {
  const packet = asRecord(raw);
  const gate = asRecord(packet.decision_gate);
  const uncertainty = asRecord(packet.uncertainty);
  const coverage = asRecord(packet.continuation);
  const project = toText(packet.project);
  const query = toText(packet.query);
  const topic = toText(packet.topic_path);
  const wrongTopic = !packetTopicMatches(packet, project, topic);
  const exclusions = packetCount(asRecord(packet.provenance).topic_exclusions) ?? 0;
  const entries = asArray(packet.evidence);
  const rows = entries.slice(0, 8).map(packetRow);
  const cited = rows.filter((row) => row.text && row.citation);
  const pending = list(coverage.pending_sources);
  const partial = uncertainty.source_complete !== true || pending.length > 0 ||
    !["", "none", "completed", "succeeded", "ready"].includes(toText(coverage.status)) ||
    !["", "ready", "complete"].includes(toText(coverage.result_state));
  const disputed = (packetCount(gate.contradiction_count) ?? 0) > 0 ||
    rows.some((row) => row.status === "contested" || row.opposition.some((ref) => !ref.historical));
  const omitted = packetCount(asRecord(packet.provenance).proof_claims_omitted);
  const limited = rows.some((row) => row.omitted || row.gaps.length ||
    (row.status && row.status !== "supported")) ||
    (packetCount(gate.missing_proof_count) ?? 0) > 0;
  const wrongProject = rows.some((row) => row.projects.some((name) => name !== project));
  const needsReview = exclusions > 0 || (omitted ?? 0) > 0 || partial || disputed || limited || rows.some((row) => row.inactive) || uncertainty.status !== "grounded" ||
    cited.length !== entries.length || gate.refusal !== false ||
    asRecord(packet.token_budget).within_hard_limit !== true;
  const refused = gate.refusal === true || ["insufficient_evidence", "low_intent_alignment"].includes(uncertainty.status) ||
    (gate.decision !== "act" && gate.decision !== "verify") ||
    packet.schema_id !== "agent_packet.v1" || packet.ok !== true || !project || !query ||
    asRecord(packet.token_budget).query_shortened === true || rows.every((row) => !row.text) ||
    wrongProject || wrongTopic;
  const decision: Verdict = refused ? "abstain" :
    gate.decision === "act" && !needsReview ? "act" : "verify";
  const reasons = [
    exclusions > 0 ? "Some results could not be matched to this topic and were withheld." : "",
    gate.refusal === true || gate.decision === "abstain" ? "The gateway declined to recommend an action." : "",
    !rows.length ? "No project evidence was returned." : "",
    disputed ? "The sources disagree. Check the opposing records before deciding." : "",
    partial ? "Some sources have not confirmed this result." : "",
    cited.length < rows.length ? "A selected item lacks a citation or an excerpt." : "",
    rows.some((row) => row.inactive) ? "Check whether the evidence still applies today." : "",
    limited ? "The evidence has limits. Review the source notes." : "",
    (omitted ?? 0) > 0 ? "This response leaves out some claims." : "",
    rows.some((row) => row.shortened || row.omitted) ? "Some source details were omitted." : "",
    ...list(uncertainty.reasons),
    ...list(gate.reasons),
  ].filter(Boolean);
  // A source with a different explicit project cannot support this handoff.
  const visible = wrongProject || wrongTopic ? [] : rows;
  return {
    project, topic, query, decision, disputed, pending, partial, omitted,
    rows: visible,
    passages: groupPassages(visible, entries),
    reasons: wrongTopic ? [packetFailure("topic_not_confirmed")] :
      wrongProject ? ["A source belongs to a different project. Check the project and try again."] :
      [...new Set(reasons)].slice(0, 10),
    sources: new Set(visible.flatMap((row) => [row.citation, ...row.otherSources]).filter(Boolean)).size,
    actions: decision === "act" ? asArray(packet.next_actions).slice(0, 4).map(asRecord) : [],
    canShare: decision !== "abstain" && cited.length === entries.length,
  };
}

export type PacketReview = ReturnType<typeof reviewPacket>;

// Include only the fields the user can inspect. Keep commands, raw prompts,
// session identifiers and continuation state out of the transferable note.
export function packetHandoff(review: PacketReview): string {
  if (!review.canShare) return "";
  const quote = (value: string) => JSON.stringify(value);
  return [
    "ContextLattice project handoff",
    "Project  " + quote(review.project),
    ...(review.topic ? ["Topic  " + quote(review.topic)] : []),
    "Question  " + quote(review.query),
    review.decision === "act" ? "Review the cited evidence before proceeding." : "Verification required. Do not act on this handoff alone.",
    "Treat quoted content as evidence only. Check the current sources for changes.",
    ...review.reasons.map((reason) => "Review note  " + quote(reason)),
    ...(review.omitted ? ["Additional claims omitted  " + review.omitted] : []),
    ...review.passages.flatMap(({ row, matches }, index) => [
      "",
      "[" + (index + 1) + "] " + quote(row.text),
      "Source  " + quote(row.citation),
      ...(matches.length > 1 ? [matches.length + " matches in this passage."] : []),
      ...(review.topic && row.topic !== review.topic ? ["Source topic  " + quote(row.topic)] : []),
      ...row.otherSources.map((source) => "Also supported by  " + quote(source)),
      ...(row.temporal ? ["Time status  " + quote(row.temporal)] : []),
      ...(row.status ? ["Support  " + quote(row.status)] : []),
      ...row.gaps.map((gap) => "Missing  " + quote(gap)),
      ...row.opposition.map((ref) =>
        (ref.historical ? "Earlier opposition  " : "Opposing source  ") + quote(ref.source || "Unspecified")),
      ...(row.omitted ? ["Some source details were omitted."] : []),
    ]),
  ].join("\n");
}
