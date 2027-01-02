package main

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"
)

func TestAgentPacketIntegerRatioBoundarySurvivesWireRoundTrip(t *testing.T) {
	// At these boundaries the ratio rounds to 2 for one count and 2.002 for
	// the other. A serializer that simply guesses a larger count never settles.
	for _, test := range []struct {
		name            string
		baseline, nanos int
	}{
		{"integer", 4302, 12019721},
		{"rounded", 4307, 37776266},
		{"overhead", 2153, 18888133},
		{"ordinary", 9000, 0},
	} {
		t.Run(test.name, func(t *testing.T) {
			now := time.Date(2026, 9, 14, 10, 0, 0, test.nanos, time.UTC)
			request := frontierT2PacketRequest()
			response := frontierT2PacketResponse()
			anyMap(response["token_impact"])["baseline_tokens_estimate"] = test.baseline
			packet := buildAgentPacket(response, request, "tools_synthesis_pack_v2")
			visible := frontierT2CloneMap(t, agentPacketModelVisibleProjection(packet))
			packet = finalizeAgentPacketWithIdentity(packet, nil, request, now)
			raw, err := json.Marshal(packet)
			if err != nil {
				t.Fatal(err)
			}
			var decoded map[string]any
			if err := json.Unmarshal(raw, &decoded); err != nil {
				t.Fatal(err)
			}
			if _, reason := validateAgentPacketSelf(decoded, now.Add(time.Second), true); reason != "" {
				t.Fatalf("retained packet failed validation: %s reported=%v observed=%d", reason, anyMap(decoded["token_budget"])["actual_tokens"], contextPackCountAnyTokens(decoded).Tokens)
			}
			if !reflect.DeepEqual(visible, agentPacketModelVisibleProjection(decoded)) {
				t.Fatal("accounting changed the evidence or other model-visible fields")
			}
			if size := anyToInt(anyMap(decoded["format_contract"])["actual_json_bytes"], 0); size != len(raw) {
				t.Fatalf("reported JSON bytes %d, serialized %d", size, len(raw))
			}
			impact := anyMap(decoded["token_impact"])
			if test.name == "overhead" && (anyToInt(impact["net_token_delta"], 0) >= 0 ||
				anyToInt(impact["saved_tokens_estimate"], -1) != 0 || anyToString(impact["warning"]) == "") {
				t.Fatal("a valid overhead measurement was replaced with a savings claim")
			}
			count := contextPackCountAnyTokens(decoded)
			if !count.TokenizerExact || anyToInt(impact["wire_tokens_exact"], 0) != count.Tokens ||
				anyToInt(impact["model_visible_context_tokens_exact"], 0) != contextPackCountAnyTokens(visible).Tokens ||
				anyToInt(impact["baseline_tokens_estimate"], 0) != test.baseline ||
				anyToInt(impact["compiled_prompt_tokens_estimate"], 0) != 1800 {
				t.Fatal("lost exact transport, model-visible, or original baseline accounting")
			}
			request = frontierT2DeltaRequest(t, decoded)
			next := finalizeAgentPacketForRequestAt(buildAgentPacket(frontierT2ChangedResponse(t), request, "tools_synthesis_pack_v2"), request, now.Add(time.Minute))
			if next["schema_id"] != agentPacketDeltaContractID {
				t.Fatalf("a verified retained packet should be usable for the next update: %v", next["delta_fallback"])
			}
			if _, err := reconstructAgentPacket(decoded, next, now.Add(2*time.Minute), true); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestAgentPacketUnavailableBaselineSurvivesWireRoundTrip(t *testing.T) {
	now := time.Date(2026, 9, 15, 10, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name   string
		impact any
	}{
		{"none", nil}, {"missing", map[string]any{"compiled_prompt_tokens_estimate": 43}}, {"negative", map[string]any{"baseline_tokens_estimate": -12}}, {"unknown", map[string]any{"baseline_tokens_estimate": "unknown", "moat_claim": "savings"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, resp := frontierT2PacketRequest(), frontierT2PacketResponse()
			resp["token_impact"] = tc.impact
			before := frontierT2CloneMap(t, resp)
			packet := finalizeAgentPacketForRequestAt(buildAgentPacket(resp, req, "synthesis_pack_v2"), req, now)
			wire := frontierT2CloneMap(t, packet)
			if _, reason := validateAgentPacketSelf(wire, now.Add(time.Second), true); reason != "" {
				t.Fatal(reason)
			}
			impact := anyMap(wire["token_impact"])
			cost := contextPackCountAnyTokens(wire).Tokens
			if impact["baseline_kind"] != "unavailable" || anyToInt(impact["baseline_tokens_estimate"], -1) != 0 || anyToInt(impact["saved_tokens_estimate"], -1) != 0 || anyToInt(impact["net_token_delta"], 0) != -cost || anyToInt(impact["transport_tokens_exact"], 0) != cost || anyToString(impact["warning"]) == "" || impact["moat_claim"] != nil {
				t.Fatalf("missing comparison must count the response without claiming savings: %v", impact)
			}
			if tokenImpactEntryFromSample(impact) != nil {
				t.Fatal("unavailable comparison entered savings telemetry")
			}
			if !reflect.DeepEqual(before, frontierT2CloneMap(t, resp)) {
				t.Fatal("accounting changed the source response")
			}
		})
	}
}
