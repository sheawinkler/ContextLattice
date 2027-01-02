package main

import (
	"strings"
	"testing"
	"time"
)

func languagePacket(t *testing.T, query, statement string) map[string]any {
	t.Helper()
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	req := map[string]any{"query": query, "project": "example", "agent_id": "fixture", "hard_limit_tokens": 1536, "target_context_pack_tokens": 1200}
	rows := []any{map[string]any{"text": statement, "citation": "notes/team.md"}}
	response := map[string]any{
		"ok": true, "project": "example", "agent_id": "fixture", "query": query,
		"context_pack":    map[string]any{"ranked_evidence": rows},
		"source_coverage": map[string]any{"complete": true, "returned": []any{"topic_rollups"}},
		"synthesis_pack": map[string]any{
			"decision_gate":            map[string]any{"decision": "act", "reasons": []any{"upstream recommendation"}},
			"recommended_next_actions": []any{map[string]any{"label": "run", "command": "execute-pilot"}},
		},
		"token_impact": map[string]any{"baseline_tokens_estimate": contextPackCountAnyTokens(rows).Tokens},
	}
	packet := finalizeAgentPacketWithIdentity(buildAgentPacket(response, req, "synthesis_pack_v2"), nil, req, now)
	if _, reason := validateAgentPacketSelf(packet, now.Add(time.Second), true); reason != "" {
		t.Fatalf("invalid packet: %s", reason)
	}
	return packet
}

func TestAgentPacketLanguageRequiresVisibleTerms(t *testing.T) {
	cases := []struct{ query, text, want string }{
		{"API", "Build is ready.", "abstain"},
		{"API", "The API is ready.", "act"},
		{"Go", "A good idea.", "abstain"},
		{"signed", "Unsigned preview.", "abstain"},
		{"ship", "A membership change.", "abstain"},
		{"記憶修正", "安装指南。", "abstain"},
		{"记忆更正", "随时记忆更正。", "act"},
		{"確認", "再確認しました。", "act"},
		{"нужна память", "другая тема", "abstain"},
		{"нужна память", "Нужна память для архива.", "act"},
		{"عقد الفاتورة", "عقد الفاتورة موجود", "act"},
		{"", "Ready.", "abstain"},
		{"...", "Ready.", "abstain"},
		{"publish publish publish archive ledger verdict", "Publish a separate item.", "verify"},
		{"API 502", "API 503 cleared.", "verify"},
		{"PR 42", "PR 427 is ready.", "verify"},
		{"PR 42", "PR #42 is ready.", "act"},
		{"ship version v2.4.1", "Ship version v2.4.9.", "verify"},
		{"v2.4.1", "v2.4.10 released.", "abstain"},
		{"v2.4.1", "Current version is v2.4.1.", "act"},
		{"release 2027-01-03", "Release 2027-01-30.", "verify"},
		{"daily trial review release routing build schedule change PR 901", "Daily trial review release routing build schedule change PR 902.", "verify"},
		{"Is the CLI ready?", "Ready to bake.", "verify"},
		{"is the cli ready?", "Ready to bake.", "verify"},
		{"is the cli ready?", "CLI ready.", "act"},
		{"kpi review", "Annual review.", "verify"},
		{"UI status", "Queue status pending.", "verify"},
	}
	for _, tc := range cases {
		t.Run(tc.query, func(t *testing.T) {
			packet := languagePacket(t, tc.query, tc.text)
			assertPacketDecision(t, packet, tc.want)
		})
	}
}

func TestAgentPacketLeadingClipCannotAuthorizeAction(t *testing.T) {
	query := strings.Repeat("review ", 260) + "do not release"
	packet := languagePacket(t, query, "Review.")
	assertPacketDecision(t, packet, "verify")
	if !anyToBool(anyMap(packet["token_budget"])["query_shortened"]) {
		t.Fatal("truncated objective missing its disclosure")
	}
}

func TestAgentPacketIdentifierLostWhenRowsAreRemoved(t *testing.T) {
	req, resp := frontierT2PacketRequest(), frontierT2PacketResponse()
	resp["query"] = "verify release schedule PR 104"
	anyMap(resp["context_pack"])["ranked_evidence"] = []any{
		map[string]any{"text": "Verify release schedule PR 103", "citation": "notes/old.md", "project": resp["project"], "topic_path": resp["topic_path"]},
		map[string]any{"text": "Verify release schedule PR 104", "citation": "notes/current.md", "project": resp["project"], "topic_path": resp["topic_path"]},
	}
	packet := buildAgentPacket(resp, req, "context_pack")
	assertPacketDecision(t, packet, "act")
	packet["evidence"] = contextPackAnyList(packet["evidence"])[:1]
	refreshAgentPacketDecision(packet, 800)
	assertPacketDecision(t, packet, "verify")
	if anyMap(packet["uncertainty"])["status"] != "partial_alignment" {
		t.Fatal("missing identifier must require verification")
	}
}
