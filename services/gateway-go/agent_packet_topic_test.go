package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const packetTopicFixture = "service/配送"

func packetTopicFinding(topic, tag string) map[string]any {
	return map[string]any{
		"kind": "decision", "project": "north", "topic_path": topic, "file": "notes/" + tag + ".md",
		"source": sourceTopicRollup, "text": "Check route availability for " + tag, "score": 0.9,
		// Identifiers are display text. Matching on them would admit a sibling.
		"citation": "north / " + tag + " / source / " + packetTopicFixture,
	}
}

func packetTopicClaim(finding map[string]any) map[string]any {
	return map[string]any{
		"claim_id": finding["file"], "claim_type": "decision", "statement": finding["text"], "proof_status": "supported",
		"support": []any{proofEvidenceReference(finding)},
	}
}

func packetTopicResponse(topic string, findings []any, projection string) map[string]any {
	response := map[string]any{
		"ok": true, "project": "north", "topic_path": topic, "query": "Check route availability",
		"source_coverage":    map[string]any{"complete": true, "returned": []any{sourceTopicRollup}},
		"context_pack":       map[string]any{"ranked_evidence": findings, "files_to_read": []any{"notes/outside.md"}},
		"writeback_required": true,
	}
	if projection != "context_pack" {
		response["synthesis_pack"] = map[string]any{
			"decision_gate":            map[string]any{"decision": "act"},
			"recommended_next_actions": []any{map[string]any{"label": "follow up", "command": "inspect notes/outside.md"}},
			projection:                 findings,
		}
	}
	return response
}

func packetTopicResult(t *testing.T, response map[string]any, topic string, hard int) map[string]any {
	t.Helper()
	request := map[string]any{"output_mode": agentPacketContractID, "project": "north", "topic_path": topic, "target_context_pack_tokens": 256, "hard_limit_tokens": hard}
	packet := buildAgentPacket(response, request, "synthesis_pack_v2")
	if hard == 0 {
		return packet
	}
	result := finalizeAgentPacketForRequestAt(packet, request, time.Unix(1800000000, 0).UTC())
	if result["ok"] != true || result["schema_id"] != agentPacketContractID || anyMap(result["token_budget"])["within_hard_limit"] != true {
		t.Fatalf("invalid transport %v, %v", result["schema_id"], result["token_budget"])
	}
	return result
}

func TestAgentPacketTopicProjectsBeforeRanking(t *testing.T) {
	var claims []any
	for i := 0; i < 11; i++ {
		row := packetTopicFinding("service/site", "outside-"+string(rune('a'+i)))
		row["retrieval_scope"] = currentStateRetrievalScopeAncestor
		claims = append(claims, packetTopicClaim(row))
	}
	exact := packetTopicClaim(packetTopicFinding(packetTopicFixture, "exact"))
	child := packetTopicClaim(packetTopicFinding(packetTopicFixture+"/today", "child"))
	claims = append(claims, exact, child)
	response := packetTopicResponse(packetTopicFixture, claims, "proof_claims")
	before, _ := json.Marshal(response)
	for _, hard := range []int{4000, 256} {
		packet := packetTopicResult(t, response, packetTopicFixture, hard)
		p := anyMap(packet["provenance"])
		rows := contextPackAnyList(packet["evidence"])
		if hard == 4000 && len(rows) != 2 {
			t.Fatalf("wanted both matching claims, got %d", len(rows))
		}
		if anyToInt(p["proof_claim_candidates"], -1) != 13 || anyToInt(p["proof_claims_returned"], -1) != len(rows) || anyToInt(p["proof_claims_omitted"], -1) != 13-len(rows) || anyToInt(p["topic_exclusions"], -1) != 11 {
			t.Fatalf("inconsistent exclusions %v", p)
		}
		for _, row := range rows {
			item := anyMap(row)
			if item["project"] != "north" || (item["topic_path"] != packetTopicFixture && item["topic_path"] != packetTopicFixture+"/today") {
				t.Fatal("missing structured scope")
			}
		}
		data, _ := json.Marshal(packet)
		if strings.Contains(string(data), "outside-") || strings.Contains(string(data), "outside.md") || anyMap(packet["decision_gate"])["decision"] == "act" {
			t.Fatal("withheld evidence survived compact review or promoted action")
		}
	}
	after, _ := json.Marshal(response)
	if string(before) != string(after) {
		t.Fatal("packet mutated the full synthesis")
	}
}

func TestAgentPacketTopicRequiresMetadata(t *testing.T) {
	for _, kind := range []string{"context_pack", "high_signal_findings", "proof_claims"} {
		t.Run(kind, func(t *testing.T) {
			var rows []any
			for _, bad := range []string{"", "service", packetTopicFixture + "-archive", packetTopicFixture + "/../site", "Service/配送", packetTopicFixture + "/" + strings.Repeat("語", 90)} {
				rows = append(rows, packetTopicFinding(bad, "outside-"+string(rune('a'+len(rows)))))
			}
			other := packetTopicFinding(packetTopicFixture, "outside-other")
			other["project"] = "south"
			rows = append(rows, other)
			if kind == "proof_claims" {
				for i, row := range rows {
					rows[i] = packetTopicClaim(anyMap(row))
				}
			}
			packet := packetTopicResult(t, packetTopicResponse(packetTopicFixture, rows, kind), packetTopicFixture, 0)
			if len(contextPackAnyList(packet["evidence"])) != 0 || anyMap(packet["decision_gate"])["decision"] != "abstain" || anyToInt(anyMap(packet["provenance"])["topic_exclusions"], -1) != len(rows) {
				t.Fatal("unsupported topic must withhold every row and abstain")
			}
		})
	}
}

func TestAgentPacketTopicDoesNotCherryPickProof(t *testing.T) {
	claim := packetTopicClaim(packetTopicFinding(packetTopicFixture, "valid"))
	claim["proof_status"] = "contested"
	claim["opposition"] = []any{map[string]any{"kind": "temporal_claim", "ref_id": "disputed", "role": "current_opposition"}}
	response := packetTopicResponse(packetTopicFixture, []any{claim}, "proof_claims")
	packet := packetTopicResult(t, response, "/"+packetTopicFixture+"/", 0)
	rows := contextPackAnyList(packet["evidence"])
	if len(rows) != 1 || len(contextPackAnyList(anyMap(anyMap(rows[0])["proof"])["opposition"])) != 1 || anyMap(packet["decision_gate"])["decision"] == "act" {
		t.Fatal("lost a same-scope dispute")
	}
	claim["opposition"] = append(contextPackAnyList(claim["opposition"]), proofEvidenceReference(packetTopicFinding("service/site", "outside")))
	packet = packetTopicResult(t, response, packetTopicFixture, 0)
	if len(contextPackAnyList(packet["evidence"])) != 0 || anyMap(packet["decision_gate"])["decision"] != "abstain" {
		t.Fatal("kept a finding while hiding its counterevidence")
	}
}

func TestAgentPacketTopicContracts(t *testing.T) {
	for _, kind := range []string{"context_pack", "high_signal_findings", "proof_claims"} {
		var item any = packetTopicFinding(packetTopicFixture+"/regional", "nearby")
		if kind == "proof_claims" {
			item = packetTopicClaim(anyMap(item))
		}
		response := packetTopicResponse(packetTopicFixture, []any{item}, kind)
		scoped := packetTopicResult(t, response, packetTopicFixture, 0)
		rows := contextPackAnyList(scoped["evidence"])
		if len(rows) != 1 || anyMap(rows[0])["topic_path"] != packetTopicFixture+"/regional" || anyMap(scoped["provenance"])["topic_exclusions"] != nil {
			t.Fatalf("%s lost an eligible descendant", kind)
		}
		for _, bad := range []string{"service/other", packetTopicFixture + "/../配送", strings.Repeat("a", 241)} {
			result := packetTopicResult(t, response, bad, 0)
			if len(contextPackAnyList(result["evidence"])) != 0 || anyMap(result["decision_gate"])["decision"] != "abstain" {
				t.Fatalf("%s broadened mismatched or invalid topic", kind)
			}
		}
		// A server hint by itself is not an explicit user filter.
		response["topic_path"] = "service/other"
		full := packetTopicResult(t, response, "", 0)
		if len(contextPackAnyList(full["evidence"])) != 1 || anyMap(full["provenance"])["topic_exclusions"] != nil {
			t.Fatalf("%s changed unscoped selection", kind)
		}
	}
}

func TestAgentPacketTopicLabelsAreNotProof(t *testing.T) {
	row := packetTopicFinding("regional/shipments/6831", "local")
	row["text"] = "Only staffing schedules are recorded."
	response := packetTopicResponse("regional/shipments", []any{packetTopicClaim(row)}, "proof_claims")
	response["query"] = "north regional shipments 6831"
	for _, path := range []string{"", "regional/shipments"} {
		packet := packetTopicResult(t, response, path, 0)
		for _, refresh := range []bool{false, true} {
			if refresh {
				refreshAgentPacketDecision(packet, 800)
			}
			if anyMap(packet["decision_gate"])["decision"] != "abstain" || anyToFloat(anyMap(packet["uncertainty"])["evidence_alignment"]) != 0 {
				t.Fatal("a project or topic label counted as support for a claim")
			}
		}
	}
}

func TestAgentPacketTopicExclusionPreservesRefusal(t *testing.T) {
	primary := packetTopicFinding(packetTopicFixture, "primary")
	sibling := packetTopicFinding("service/regional", "elsewhere")
	response := packetTopicResponse(packetTopicFixture, []any{packetTopicClaim(primary), packetTopicClaim(sibling)}, "proof_claims")
	for _, decision := range []string{"act", "verify", "abstain"} {
		gate := anyMap(anyMap(response["synthesis_pack"])["decision_gate"])
		gate["decision"] = decision
		packet := packetTopicResult(t, response, packetTopicFixture, 0)
		got := anyMap(packet["decision_gate"])
		want := "verify"
		if decision == "abstain" {
			want = "abstain"
		}
		if got["decision"] != want || anyToInt(anyMap(packet["provenance"])["topic_exclusions"], 0) != 1 {
			t.Fatalf("changed %s to %v", decision, got)
		}
		for _, entry := range contextPackAnyList(packet["next_actions"]) {
			if anyToString(anyMap(entry)["command"]) != "" {
				t.Fatal("command survived partial scope")
			}
		}
	}
}

func TestAgentPacketTopicKeepsAncestorInFullResearchOnly(t *testing.T) {
	t.Setenv("GO_RETRIEVAL_AUTHORITATIVE_CURRENT_STATE_FAST_PATH_ENABLED", "true")
	t.Setenv("GO_RETRIEVAL_AUTHORITATIVE_CURRENT_STATE_MIN_SCORE", "0.55")
	t.Setenv("GO_RETRIEVAL_AUTHORITATIVE_CURRENT_STATE_ANCESTOR_MIN_SCORE", "0.25")
	t.Setenv("ORCH_RETRIEVAL_SYNC_ASYNC_MIN_FAST_RESULTS", "2")
	t.Setenv("ORCH_RETRIEVAL_SOURCES", sourceTopicRollup)
	t.Setenv("ORCH_RETRIEVAL_FAST_SOURCES", sourceTopicRollup)
	t.Setenv("ORCH_RETRIEVAL_SLOW_SOURCES", "")
	backend := httptest.NewServer(http.NotFoundHandler())
	defer backend.Close()
	s := newTestServer(t, backend.URL)
	s.memoryStore = newDerivedMemoryTestStore(t)
	const path = "runbooks/cache/worker"
	const query = "cache worker rollback procedure verified recovery"
	seedMemoryGraphRepairDoc(t, s.memoryStore, "alpha", "notes/worker.md", path, query+" for queue workers", "agent", "session")
	seedMemoryGraphRepairDoc(t, s.memoryStore, "alpha", "notes/rebuild.md", "runbooks/cache/rebuild", "cache rebuild procedure verified rollback during reindex", "agent", "session")
	for _, compact := range []bool{false, true} {
		request := map[string]any{"query": query, "project": "alpha", "topic_path": path, "retrieval_mode": "balanced", "limit": 5}
		if compact {
			request["output_mode"] = agentPacketContractID
		}
		result, status, err := s.buildSynthesisPackV2Response(t.Context(), nil, request, "/memory/synthesis-pack/v2")
		if err != nil || status != 200 || result["ok"] != true {
			t.Fatalf("status %d, error %v", status, err)
		}
		if !compact {
			ancestor := false
			for _, row := range contextPackAnyList(anyMap(result["context_pack"])["ranked_evidence"]) {
				if anyMap(row)["retrieval_scope"] == currentStateRetrievalScopeAncestor {
					ancestor = true
				}
			}
			if !ancestor {
				t.Fatal("full report lost the labeled ancestor")
			}
			continue
		}
		rows := contextPackAnyList(result["evidence"])
		if result["schema_id"] != agentPacketContractID || len(rows) == 0 || anyToInt(anyMap(result["provenance"])["topic_exclusions"], 0) < 1 {
			t.Fatalf("missing scoped proof %v, %d rows", result["provenance"], len(rows))
		}
		for _, row := range rows {
			if anyMap(row)["topic_path"] != path || !strings.Contains(anyToString(anyMap(row)["citation"]), "notes/worker.md") {
				t.Fatal("a different source survived topic selection")
			}
		}
		if anyMap(result["decision_gate"])["decision"] == "act" {
			t.Fatal("a partial projection should require a check")
		}
	}
}

func TestAgentPacketTopicAloneIsNotACitation(t *testing.T) {
	for _, kind := range []string{"context_pack", "high_signal_findings"} {
		row := map[string]any{"project": "north", "topic_path": packetTopicFixture, "text": "Check route availability"}
		packet := packetTopicResult(t, packetTopicResponse(packetTopicFixture, []any{row}, kind), packetTopicFixture, 0)
		if anyMap(packet["decision_gate"])["decision"] != "verify" || anyToInt(anyMap(packet["provenance"])["citation_count"], -1) != 0 || anyMap(packet["uncertainty"])["status"] != "partial_provenance" {
			t.Fatal("scope labels were mistaken for a source")
		}
	}
}
