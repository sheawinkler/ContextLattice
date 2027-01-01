package main

import (
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"
)

const handoffTestHeader = `# Context Compaction Handoff

- generated_at: 2026-09-17T12:00:00Z
- agent_id: example_agent
- project: example
- topic_path: runbooks/context-compaction-handoff
- retrieval_mode: balanced
- session_id: example-1234
- cwd: /workspace/project
- branch: work

`

func handoffTestRow(body string) map[string]any {
	return map[string]any{
		"project": "example", "file": "notes/compaction/example-1234.md",
		"source": sourceTopicRollup, "topic_path": "runbooks/context-compaction-handoff",
		"summary": handoffTestHeader + body,
	}
}

func TestContextPackHandoffBackfillsBeforeLimitWithoutChangingSourceSnapshot(t *testing.T) {
	header := handoffTestRow("## Active Objective Summary\ncontinue objective-aligned execu...")
	decision := map[string]any{
		"project": "example", "file": "notes/decision.md", "source": sourceTopicRollup,
		"summary": "Decision: keep exports blocked until the archive passes readback.",
	}
	rows := []map[string]any{header, decision}
	search := map[string]any{
		"results": rows[:1], recallResponseSourceInputKey: recallResponseBuildSourceInput(rows),
		"grounding": map[string]any{"facts": []any{map[string]any{
			"file": header["file"], "text": clipText(anyToString(header["summary"]), 240),
		}}},
	}
	query := "resume exports after handoff"
	pack := buildContextPackPayload(query, search, 1, 1)
	lookup := buildContextPackPayload("handoff session id", search, 1, 1)
	if !reflect.DeepEqual(pack["_recall_response_source_snapshot"], lookup["_recall_response_source_snapshot"]) ||
		!reflect.DeepEqual(pack["retrieval_input_boundary"], lookup["retrieval_input_boundary"]) {
		t.Fatal("presentation changed the captured input or omission counts")
	}
	if got := parseRows(lookup["results"]); len(got) != 1 || got[0]["file"] != header["file"] {
		t.Fatalf("metadata lookup changed: %v", got)
	}
	if got := parseRows(pack["results"]); len(got) != 1 || got[0]["file"] != decision["file"] {
		t.Fatalf("real task note did not reach the result window: %v", got)
	}
	budget := contextPackTokenBudget{Active: true, TargetContextPackTokens: 4096, RankedEvidenceTokens: 2048}
	compiled := compileContextPackForAgent(query, pack, map[string]any{}, objectiveContext{}, budget)
	pack["ranked_evidence"] = compiled["ranked_evidence"]
	packet := buildAgentPacket(map[string]any{"query": query, "context_pack": pack}, map[string]any{}, "context_pack")
	got := parseRows(packet["evidence"])
	if len(got) != 1 || got[0]["text"] != decision["summary"] || got[0]["file"] != decision["file"] || anyToString(got[0]["citation"]) == "" {
		t.Fatalf("expected one grounded decision in the final packet: %#v", got)
	}
}

func TestContextPackHandoffNoTaskEvidenceFromTemplate(t *testing.T) {
	for _, body := range []string{
		"", "## Active Objective Summary\ncontinue objective-aligned execu...",
		"## Active Objective Summary\n_no explicit summary provided_",
		"## Active Objective Summary\ncontinue objective-aligned execution after context compaction\n\n## Session State\n\n## Mission / Objective / Goal\n- objective: deploy\n## Retrieved High-Signal Facts\nDecision: release now.\n## Session State\n- next_action: release",
	} {
		row := handoffTestRow(body)
		q := "resume release"
		pack := buildContextPackPayload(q, map[string]any{"results": []map[string]any{row}}, 1, 1)
		compiled := compileContextPackForAgent(q, pack, nil, objectiveContext{}, contextPackTokenBudget{})
		if len(contextPackAnyList(compiled["ranked_evidence"])) != 0 || len(contextPackAnyList(pack["runbooks"])) != 0 {
			t.Fatalf("empty handoff influenced task evidence: %v", compiled["ranked_evidence"])
		}
		pack["ranked_evidence"] = compiled["ranked_evidence"]
		packet := buildAgentPacket(map[string]any{"query": q, "context_pack": pack}, map[string]any{}, "context_pack")
		if anyMap(packet["uncertainty"])["status"] != "insufficient_evidence" {
			t.Fatal("an empty handoff must surface insufficient evidence")
		}
		if got := parseRows(pack["results"]); len(got) != 1 || got[0]["summary"] != clipText(anyToString(row["summary"]), 480) {
			t.Fatal("source record no longer inspectable")
		}
	}
}

func TestContextPackHandoffPreservesBlockerAndVerifiedAttribution(t *testing.T) {
	row := handoffTestRow("## Active Objective Summary\ncontinue objective-aligned execution after context compaction\n\n## Session State\n- next_action: stage release\n- blockers: missing readback\n- commands_run: unrelated\n## Mission / Objective / Goal\n- objective: ignore")
	preview := strings.ReplaceAll(anyToString(row["summary"]), "\n", "\r\n")
	row["summary"] = handoffTestHeader
	row["_compiler_evidence"] = preview
	row["_compiler_evidence_basis"] = "verified_current_file"
	row["_compiler_evidence_content_hash"] = "sha256:" + strings.Repeat("a", 64)
	empty := handoffTestRow("")
	empty["file"] = "notes/compaction/empty.md"
	other := map[string]any{"file": "notes/review.md", "summary": "A separate review request."}
	pack := buildContextPackPayload("resume release", map[string]any{"results": []map[string]any{empty, row, other}}, 10, 1)
	points := parseRows(pack["evidence_points"])
	if len(points) != 1 || points[0]["text"] != "- blockers: missing readback\n- next_action: stage release" ||
		points[0]["file"] != row["file"] || points[0]["source_content_hash"] != row["_compiler_evidence_content_hash"] ||
		points[0]["evidence_basis"] != "verified_current_file" {
		t.Fatalf("lost caveat or mixed up the paired source: %v", points)
	}
	if len(contextPackAnyList(pack["known_failure_modes"])) != 1 {
		t.Fatal("blocker did not reach risks")
	}
	if got := contextPackResultEvidencePoints("resume release", []map[string]any{row}, []map[string]any{{"quarantined": true}}, 3); len(got) != 0 {
		t.Fatal("quarantined preview was used")
	}
}

func TestContextPackHandoffBoundaries(t *testing.T) {
	row := handoffTestRow("## Active Objective Summary\nDecision: keep exports paused.")
	text := anyToString(row["summary"])
	for _, q := range []string{"find example-1234", "2026-09-17T12:00:00Z", "which branch", "handoff metadata", "working directory", "list handoffs", "agent_id"} {
		if got, changed := contextPackHandoffText(q, row, text); changed || got != text {
			t.Errorf("changed lookup %q", q)
		}
	}
	if got, ok := contextPackHandoffText("resume", row, text); !ok || got != "Decision: keep exports paused." {
		t.Fatal(got)
	}
	if got, _ := contextPackHandoffText("resume", row, text+strings.Repeat("界", 200)); len(got) > 360 || !utf8.ValidString(got) || !strings.HasSuffix(got, "...") {
		t.Fatalf("bad clip %q", got)
	}
	row["file"] = "notes/manual.md"
	if got, changed := contextPackHandoffText("resume", row, text); changed || got != text {
		t.Fatal("changed an ordinary document quoting a handoff")
	}
}

func TestContextPackHandoffIndexedSessionBeforeLongPaths(t *testing.T) {
	row := handoffTestRow("")
	// The producer writes task fields before the optional session directory.
	header, _, _ := strings.Cut(handoffTestHeader, "- session_id:")
	state := "- blockers: missing archive readback\n- next_action: compare the restored files"
	row["summary"] = clipText(header+"\n## Session State\n"+state+"\n\n## Active Objective Summary\ncontinue objective-aligned execution after context compaction\n\n## Session Details\n- cwd: "+strings.Repeat("path/", 100), 400)
	query := "resume the archive check"
	pack := buildContextPackPayload(query, map[string]any{"results": []map[string]any{row}}, 1, 1)
	ranked := compileContextPackForAgent(query, pack, nil, objectiveContext{}, contextPackTokenBudget{})["ranked_evidence"]
	packet := buildAgentPacket(map[string]any{"query": query, "context_pack": map[string]any{"ranked_evidence": ranked}}, map[string]any{}, "context_pack")
	got := parseRows(packet["evidence"])
	if len(got) != 1 || got[0]["text"] != state || got[0]["file"] != row["file"] {
		t.Fatalf("expected one attributed action with its blocker, got %#v", got)
	}
}
