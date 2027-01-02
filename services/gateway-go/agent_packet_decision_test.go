package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestAgentPacketDecisionRequiresVisibleSupport(t *testing.T) {
	const request = "archive publication review decision"
	for _, tc := range []struct {
		name, upstream, text    string
		complete, cited, refuse bool
		want                    string
	}{
		{"complete", "act", request, true, true, false, "act"},
		{"partial", "act", "Review the schedule.", true, true, false, "verify"},
		{"weak", "act", "Schedule a meeting.", true, true, false, "abstain"},
		{"empty", "act", "", true, true, false, "abstain"},
		{"pending", "act", request, false, true, false, "verify"},
		{"uncited", "act", request, true, false, false, "verify"},
		{"uncited without synthesis", "", request, true, false, false, "verify"},
		{"sparse", "verify", request, true, true, false, "verify"},
		{"upstream abstention", "abstain", request, true, true, false, "abstain"},
		{"explicit refusal", "verify", request, true, true, true, "abstain"},
		{"unknown", "later", request, true, true, false, "abstain"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			response := frontierT2PacketResponse()
			response["query"] = request
			anyMap(response["source_coverage"])["complete"] = tc.complete
			row := map[string]any{"text": tc.text, "project": response["project"], "topic_path": response["topic_path"]}
			if tc.cited {
				row["citation"] = "notes/archive.md"
			}
			upstream := map[string]any{"decision": tc.upstream, "refusal": tc.refuse, "supported_claims": 1, "reasons": []any{"from synthesis"}}
			synthesis := map[string]any{"high_signal_findings": []any{row}}
			if tc.upstream != "" {
				synthesis["decision_gate"] = upstream
			}
			response["synthesis_pack"] = synthesis
			packet := buildAgentPacket(response, frontierT2PacketRequest(), "synthesis_pack_v2")
			assertPacketDecision(t, packet, tc.want)
			gate := anyMap(packet["decision_gate"])
			if tc.upstream != "" && (gate["supported_claims"] != 1 || upstream["decision"] != tc.upstream) {
				t.Fatal("lost or mutated upstream metadata")
			}
			if tc.upstream == "act" && tc.want != "act" {
				if reasons := anyToStringList(gate["reasons"], 4); len(reasons) == 0 || reasons[0] == "from synthesis" {
					t.Fatal("missing reason for tightening the decision")
				}
			}
		})
	}
}

func assertPacketDecision(t *testing.T, packet map[string]any, want string) {
	t.Helper()
	gate := anyMap(packet["decision_gate"])
	if gate["decision"] != want || gate["refusal"] != (want == "abstain") {
		t.Fatalf("want %s, got %v with refusal=%v", want, gate["decision"], gate["refusal"])
	}
	if !strings.Contains(anyToString(packet["prompt"]), "Decision gate: "+want+".") {
		t.Fatal("decision missing from prompt")
	}
	if want != "act" {
		for _, raw := range contextPackAnyList(packet["next_actions"]) {
			if anyToString(anyMap(raw)["command"]) != "" {
				t.Fatal("actionable command survived a restrictive decision")
			}
		}
	}
}

func TestAgentPacketCompactionUpdatesVisibleDecision(t *testing.T) {
	response := frontierT2PacketResponse()
	response["query"] = "archive publication review decision"
	rows := contextPackAnyList(anyMap(response["context_pack"])["ranked_evidence"])
	for i, raw := range rows {
		row := anyMap(raw)
		row["text"] = strings.Repeat(string(rune('A'+i))+" check ", 32) + " archive publication review decision"
	}
	packet := buildAgentPacket(response, frontierT2PacketRequest(), "context_pack")
	assertPacketDecision(t, packet, "act")
	// Force the same clipping and row removal as the smallest wire packets.
	packet = shrinkAgentPacketToHardLimit(packet, 1)
	assertPacketDecision(t, packet, "abstain")
	visible := contextPackAnyList(packet["evidence"])
	if len(visible) != 1 || anyMap(packet["provenance"])["citation_count"] != 1 ||
		anyToFloat(anyMap(visible[0])["relevance"]) != 0 || anyToFloat(anyMap(packet["uncertainty"])["evidence_alignment"]) != 0 {
		t.Fatal("receipt or alignment describes removed evidence")
	}
}

func TestAgentPacketLongObjectivePreservesDecisionAndBudget(t *testing.T) {
	now := time.Date(2026, 9, 18, 13, 0, 0, 0, time.UTC)
	for _, hard := range []int{minimumAgentPacketHardTokens, defaultAgentPacketHardTokens} {
		request, response := frontierT2PacketRequest(), frontierT2PacketResponse()
		request["target_context_pack_tokens"], request["hard_limit_tokens"] = 1200, hard
		response["query"] = "archive publication review decision" + strings.Repeat(" 工程資料", 450)
		anyMap(response["context_pack"])["ranked_evidence"] = []any{map[string]any{
			"project": response["project"], "topic_path": response["topic_path"], "text": "Archive publication review decision is pending.", "citation": "notes/archive.md"}}
		response["source_coverage"] = map[string]any{"complete": false, "returned": []any{"topic_rollups"}}
		packet := finalizeAgentPacketWithIdentity(buildAgentPacket(response, request, "synthesis_pack_v2"), nil, request, now)
		assertPacketDecision(t, packet, "verify")
		if !utf8.ValidString(anyToString(packet["query"])) || !utf8.ValidString(anyToString(packet["prompt"])) {
			t.Fatal("invalid UTF-8")
		}
		wire, err := json.Marshal(packet)
		if err != nil {
			t.Fatal(err)
		}
		var decoded map[string]any
		if err = json.Unmarshal(wire, &decoded); err != nil {
			t.Fatal(err)
		}
		count := contextPackCountAnyTokens(decoded)
		if _, reason := validateAgentPacketSelf(decoded, now.Add(time.Second), true); reason != "" || !count.TokenizerExact || count.Tokens > hard {
			t.Fatalf("invalid wire packet at %d tokens: %s, count=%d", hard, reason, count.Tokens)
		}
	}
}

func TestAgentPacketResumePreservesLocalVerification(t *testing.T) {
	session := map[string]any{"id": "resume", "project": "sample", "objective": "Verify local state before resuming."}
	packet := buildAgentSessionPacket(session, nil, time.Date(2026, 9, 18, 13, 0, 0, 0, time.UTC))
	assertPacketDecision(t, packet, "verify")
	if anyMap(packet["uncertainty"])["status"] != "insufficient_evidence" || !strings.Contains(anyToString(packet["prompt"]), "Session: resume") {
		t.Fatal("resume lost the session reference or overstated the visible evidence")
	}
	shrinkAgentPacketToHardLimit(packet, 1)
	assertPacketDecision(t, packet, "verify")
	if !strings.Contains(anyToString(packet["prompt"]), "Session: resume") {
		t.Fatal("lost session reference after clipping")
	}
}

func TestAgentPacketDenseQueryKeepsCitationAndContinuation(t *testing.T) {
	const objective = "export reporting schema approval"
	now := time.Date(2026, 12, 9, 14, 6, 12, 0, time.UTC)
	request, response := frontierT2PacketRequest(), frontierT2PacketResponse()
	request["target_context_pack_tokens"], request["hard_limit_tokens"] = 1200, minimumAgentPacketHardTokens
	token := strings.Repeat("tok-shard_", 35)
	response["continuation_async"] = map[string]any{"token": token, "status": "succeeded"}
	response["query"] = objective + strings.Repeat("用戶點擊報表，前往下一步。", 120)
	anyMap(response["context_pack"])["ranked_evidence"] = []any{
		map[string]any{"text": objective, "citation": "notes/owner.md", "project": response["project"], "topic_path": response["topic_path"]},
	}
	packet := buildAgentPacket(response, request, "context_pack")
	// The initial 1600-byte limit already omitted part of the objective.
	assertPacketDecision(t, packet, "verify")
	packet = finalizeAgentPacketWithIdentity(packet, nil, request, now)
	assertPacketDecision(t, packet, "verify")
	budget := anyMap(packet["token_budget"])
	rows := contextPackAnyList(packet["evidence"])
	if len(rows) != 1 || anyMap(rows[0])["citation"] != "notes/owner.md" || anyMap(packet["continuation"])["token"] != token {
		t.Fatal("shortening the query lost a source or continuation")
	}
	if !anyToBool(budget["query_shortened"]) || !utf8.ValidString(anyToString(packet["query"])) || anyMap(packet["uncertainty"])["status"] != "partial_query" {
		t.Fatal("missing or malformed partial objective signal")
	}
	if _, reason := validateAgentPacketSelf(packet, now.Add(time.Second), true); reason != "" || anyToInt(budget["actual_tokens"], 0) > minimumAgentPacketHardTokens {
		t.Fatalf("invalid dense packet: %s, count=%v", reason, budget["actual_tokens"])
	}
}
