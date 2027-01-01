package main

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

func focusClaim(id, statement, citation string, gap bool) map[string]any {
	c := packetProofClaim(id, false)
	c["statement"] = statement
	anyMap(contextPackAnyList(c["support"])[0])["ref_id"] = citation
	if gap {
		c["proof_status"] = "supported_with_limits"
		c["missing_proof"] = []any{"structured temporal validity"}
	}
	return c
}

func focusPacket(claims []any, query, decision string) map[string]any {
	resp := packetProofFixture(claims)
	resp["query"] = query
	anyMap(resp["source_coverage"])["complete"] = true
	pack := anyMap(resp["synthesis_pack"])
	pack["decision_gate"] = map[string]any{"decision": decision}
	pack["recommended_next_actions"] = []any{map[string]any{"command": "run an operation"}}
	return buildAgentPacket(resp, map[string]any{}, "synthesis_pack_v2")
}

func focusIDs(packet map[string]any) []string {
	var ids []string
	for _, row := range contextPackAnyList(packet["evidence"]) {
		ids = append(ids, anyToString(anyMap(anyMap(row)["proof"])["claim_id"]))
	}
	return ids
}

func TestAgentPacketReviewProtectsDisputesAndFindsTheExactQuestion(t *testing.T) {
	const query = "runtime version v5.1"
	var claims []any
	for i := range 10 {
		claims = append(claims, focusClaim(fmt.Sprintf("gap-%d", i), "runtime version v5.11", "repeated", true))
	}
	target := focusClaim("exact", query+" is held for checks", "decision", false)
	target["temporal"] = map[string]any{"state": "active"}
	claims = append(claims, target, packetProofClaim("disputed", true))
	before, _ := json.Marshal(claims)
	packet := focusPacket(claims, query, "act")
	after, _ := json.Marshal(claims)
	if string(before) != string(after) {
		t.Fatal("source proof mutated")
	}
	if ids := focusIDs(packet); len(ids) != 8 || !reflect.DeepEqual(ids[:3], []string{"disputed", "exact", "gap-0"}) {
		t.Fatalf("conflict, exact record or caveat displaced: %v", ids)
	}
	if anyMap(packet["provenance"])["proof_claims_omitted"] != 4 {
		t.Fatal("lost omission count")
	}
	if anyMap(packet["decision_gate"])["decision"] == "act" {
		t.Fatal("contested proof allowed action")
	}
	for _, action := range contextPackAnyList(packet["next_actions"]) {
		if anyMap(action)["command"] == "run an operation" {
			t.Fatal("original command survived")
		}
	}
}

func TestAgentPacketReviewUsesVisibleTextAndDistinctCitations(t *testing.T) {
	const query = "API v4.1"
	claims := []any{
		focusClaim("hidden", strings.Repeat("other ", 62)+query, "hidden reference", false),
		focusClaim("one", query, "repeated", false),
		focusClaim("two", query, "repeated", false),
		focusClaim("three", query, "second", false),
		focusClaim("four", "API v4.10", "other version", false),
	}
	if got := focusIDs(focusPacket(claims, query, "verify")); !reflect.DeepEqual(got, []string{"one", "three", "two", "four", "hidden"}) {
		t.Fatalf("unexpected order %v", got)
	}
	for _, objective := range []string{"", "the", "API " + strings.Repeat("z", 1601)} {
		if got := focusIDs(focusPacket(claims, objective, "verify")); got[0] != "hidden" {
			t.Error("ranked against an empty or cut objective")
		}
	}
}

func TestAgentPacketReviewCannotGrantAnActionByChangingTheSubset(t *testing.T) {
	const q = "VAT 2027"
	var claims []any
	for i := range 8 {
		claims = append(claims, focusClaim(fmt.Sprintf("old-%d", i), "VAT 2026", "previous", false))
	}
	for i := range 8 {
		claims = append(claims, focusClaim(fmt.Sprintf("new-%d", i), q, "current", false))
	}
	for _, g := range []string{"act", "verify", "abstain"} {
		result := focusPacket(claims, q, g)
		if focusIDs(result)[0] != "new-0" {
			t.Fatal("missing matched receipt")
		}
		now := anyMap(result["decision_gate"])["decision"]
		if now == "act" || (g == "abstain" && now != "abstain") {
			t.Fatalf("changed %s to %s", g, now)
		}
		if anyMap(result["uncertainty"])["status"] != "grounded" {
			t.Error("did not score the visible subset")
		}
	}
}

func TestAgentPacketReviewKeepsActionOrderUnlessCurrentOppositionRequiresReview(t *testing.T) {
	const q = "API v4.1"
	claims := []any{focusClaim("one", q, "repeat", false), focusClaim("two", q, "repeat", false), focusClaim("three", q, "other", false)}
	last := anyMap(claims[2])
	last["opposition"] = []any{map[string]any{"ref_id": "opposed", "status": "active", "historical": true}}
	clean := focusPacket(claims, q, "act")
	if anyMap(clean["decision_gate"])["decision"] != "act" || focusIDs(clean)[1] != "two" {
		t.Fatal("history displaced grounded action")
	}
	last["opposition"] = []any{map[string]any{"ref_id": "opposed", "status": "active"}}
	check := focusPacket(claims, q, "act")
	if anyMap(check["decision_gate"])["decision"] != "verify" || focusIDs(check)[0] != "three" {
		t.Fatal("live opposition must be checked")
	}
}

func TestAgentPacketReviewCarriesLateEvidenceUnderTransportPressure(t *testing.T) {
	const q = "請求書 47"
	var claims []any
	for i := range 15 {
		claims = append(claims, focusClaim(fmt.Sprintf("prior-%d", i), "請求書 470", "older", true))
	}
	claims = append(claims, focusClaim("current", q+" pending", "decision", false))
	for _, hard := range []int{1536, 2400, 4000} {
		req := map[string]any{"hard_limit_tokens": hard, "target_context_pack_tokens": 1000}
		p := focusPacket(claims, q, "verify")
		anyMap(p["token_budget"])["target_tokens"] = 1000
		anyMap(p["token_budget"])["hard_limit_tokens"] = hard
		final := finalizeAgentPacketForRequestAt(p, req, time.Unix(1798819200, 0).UTC())
		if got := focusIDs(final); len(got) == 0 || got[0] != "current" || anyMap(final["decision_gate"])["decision"] == "act" || anyToInt(anyMap(final["token_budget"])["actual_tokens"], hard+1) > hard {
			t.Fatalf("hard=%d ids=%v", hard, got)
		}
	}
}

func TestAgentPacketReviewRechecksLimitedEvidenceAfterTrimming(t *testing.T) {
	const q = "runtime release"
	weak := focusClaim("limited", q, "a", true)
	full := focusClaim("supported", q, "b", false)
	assertPacketDecision(t, focusPacket([]any{weak}, q, "act"), "verify")
	packet := focusPacket([]any{weak, full}, q, "act")
	assertPacketDecision(t, packet, "act")
	packet["evidence"] = contextPackAnyList(packet["evidence"])[:1]
	refreshAgentPacketDecision(packet, 420)
	assertPacketDecision(t, packet, "verify")
}
