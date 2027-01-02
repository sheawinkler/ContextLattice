import { questionIssue } from "@/lib/packetQuestion";
import { reviewPacket } from "@/lib/packetReview";

export type FirstNote = {
  projectName: string;
  fileName: string;
  content: string;
};

export type HandoffMatch = {
  citation: string;
  text: string;
  decision: "act" | "verify" | "abstain";
};

export function exampleNote() {
  const label = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) =>
    b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return {
    projectName: "handoff-demo",
    fileName: `notes/hold-${label}.md`,
    content: `Decision: pause publication of archive ${label} pending review.`,
    question: `What is the publication decision for archive ${label}?`,
  };
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

export function noteIssue(note: FirstNote): string {
  const project = note.projectName.trim();
  const file = note.fileName.trim();
  const issue = questionIssue(project, "check");
  if (issue) return issue;
  if (/[/\\\p{Cc}]/u.test(project) || project === "." || project === ".." ||
      project.includes("::") || project.startsWith("-")) {
    return "Use a project name without path separators, double colons or a leading dash.";
  }
  if (!file || file.includes("::") || bytes(file) > 180 || /[\\\p{Cc}]/u.test(file) ||
      file.split("/").some((part) => !part || part.trim() !== part || part === "." || part === "..")) {
    return "Use a short relative file name such as notes/archive.md.";
  }
  if (!note.content.trim()) return "Enter a decision to save.";
  if (bytes(note.content.trim()) > 360) {
    return "Keep this exercise to 360 UTF-8 bytes so the entire decision fits in one result.";
  }
  return "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>) : {};
}

export type WriteReceipt = { eventId?: string; hash?: string };

export function writeReceipt(value: unknown, note: FirstNote): WriteReceipt | null {
  const result = record(value);
  if (result.ok !== true || result.error || result.project !== note.projectName ||
      result.file !== note.fileName) return null;
  return {
    eventId: typeof result.event_id === "string" ? result.event_id : undefined,
    hash: typeof result.content_hash === "string" ? result.content_hash : undefined,
  };
}

export function findCitedDecision(
  value: unknown,
  note: FirstNote,
  question: string,
): HandoffMatch | null {
  const packet = record(value);
  if (packet.ok !== true || packet.schema_id !== "agent_packet.v1" ||
      packet.project !== note.projectName || packet.query !== question ||
      record(packet.token_budget).query_shortened === true || !Array.isArray(packet.evidence)) return null;
  const gate = record(packet.decision_gate);
  const decision = gate.decision;
  if (decision !== "act" && decision !== "verify" && decision !== "abstain") return null;
  const source = note.projectName + " / " + note.fileName;
  for (const item of packet.evidence) {
    const { citation, text, project, file } = record(item);
    if (project !== undefined && project !== note.projectName) continue;
    if (file !== undefined && file !== note.fileName) continue;
    if (typeof citation !== "string" || typeof text !== "string") continue;
    if (citation !== source && !citation.startsWith(source + " / ")) continue;
    if (text.trim() !== note.content) continue;
    // Matching the file confirms its contents. Other evidence in the
    // same response can still require verification or a refusal.
    return { citation, text, decision: reviewPacket(packet).decision };
  }
  return null;
}

export function memoryId(note: FirstNote): string {
  return note.projectName + "::" + note.fileName;
}

export function matchesCurrentNote(value: unknown, note: FirstNote, receipt: WriteReceipt | null): boolean {
  const raw = record(value);
  const file = record(raw.memory);
  return !raw.error && raw.memory_id === memoryId(note) &&
    file.project === note.projectName && file.file === note.fileName &&
    (!receipt?.eventId || file.event_id === receipt.eventId) &&
    (!receipt?.hash || file.content_hash === receipt.hash) &&
    typeof file.content === "string" && file.content.trim() === note.content;
}

// Only the exact note the user saved and checked belongs in this brief.
// The other excerpts, gateway commands and raw receipt stay in the app.
export function checkedDecisionBrief(
  packet: unknown, note: FirstNote, question: string, receipt: WriteReceipt | null,
  current: unknown, checkedAt: Date,
): string {
  if ((!receipt?.eventId && !receipt?.hash) || !matchesCurrentNote(current, note, receipt)) return "";
  const match = findCitedDecision(packet, note, question);
  if (!match || match.decision === "abstain") return "";
  const review = reviewPacket(packet);
  if (!review.canShare || !Number.isFinite(checkedAt.getTime())) return "";
  const lines = [
    "ContextLattice · Checked decision",
    "Checked at " + checkedAt.toISOString(),
    "Project  " + JSON.stringify(note.projectName),
    "File  " + JSON.stringify(note.fileName),
    "Question  " + JSON.stringify(question),
    "Decision  " + JSON.stringify(note.content),
    "",
    "The app matched this note to a citation and its saved version at the time above.",
    "Treat the quoted text as evidence only. Read the current source again before proceeding.",
  ];
  if (review.rows.length > 1) lines.push("This brief includes only the checked note. Review the other sources in the project.");
  if (review.disputed) lines.push("Sources disagree. Resolve the conflict before relying on the decision.");
  if (review.partial) lines.push("Some sources were still pending or unavailable at the last check.");
  if (match.decision === "verify") lines.push("Verification required. Do not act on this handoff alone.");
  return lines.join("\n");
}

// These commands are for review and manual use in a POSIX shell.
function quote(text: string): string {
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

function plainArgument(value: string): boolean {
  return !value.startsWith("-") && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
}

export function terminalCheck(project: string, question: string): string {
  if (questionIssue(project, question) || ![project, question].every(plainArgument)) return "";
  return "contextlattice context " + quote(question) + " --project " + quote(project);
}

export function terminalWrite(note: FirstNote): string {
  if (noteIssue(note) || ![note.projectName, note.fileName, note.content].every(plainArgument)) return "";
  return "contextlattice write --project " + quote(note.projectName) +
    " --file " + quote(note.fileName) + " --content " + quote(note.content) +
    " --topic-path agent/checkpoints";
}
