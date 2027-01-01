package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestFinishExplainsUnconfirmedOutcomesWithoutClosingSession(t *testing.T) {
	cases := []struct {
		name   string
		status int
		code   string
		hint   string
	}{
		{"unavailable", 503, "quality_sample_admission_unavailable", "quality ledger"},
		{"durability", 503, "receipt_ledger_durability_unavailable", "receipt"},
		{"utility unavailable", 503, "utility_persistence_unavailable", "utility storage"},
		{"fixture unavailable", 503, "regression_fixture_persistence_unavailable", "fixture storage"},
		{"unknown", 422, "unknown_quality_sample", "original gateway"},
		{"mismatch", 422, "quality_sample_identity_mismatch", "agent"},
		{"sample conflict", 409, "quality_sample_conflict", "conflicting records"},
		{"outcome conflict", 409, "quality_sample_outcome_conflict", "existing outcome"},
		{"utility conflict", 409, "utility_outcome_conflict", "existing outcome"},
		{"foreign response", 503, "third_party_extension", ""},
		{"wrong status", 502, "quality_sample_admission_unavailable", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("CONTEXTLATTICE_GLOBAL_HOME", t.TempDir())
			caller := nativeCaller{agentID: "builder_test"}
			caller.writeSessionState("alpha", "sess-build", "review archive", map[string]any{
				"latest_context_pack_quality": map[string]any{"sample_id": "cpq_archive", "reported": false},
			})
			var posts, events atomic.Int32
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/v1/agents/sessions/sess-build":
					_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "session": map[string]any{
						"id": "sess-build", "status": "active", "agent_id": "builder_test", "project": "alpha",
					}})
				case "/telemetry/context-pack-quality/outcome":
					posts.Add(1)
					w.WriteHeader(tc.status)
					_ = json.NewEncoder(w).Encode(map[string]any{
						"ok": false, "error": tc.code, "detail": "untrusted-gateway-text",
						"outcome": map[string]any{"outcome_id": "unconfirmed-gateway-outcome"},
					})
				case "/v1/agents/sessions/event":
					events.Add(1)
					w.WriteHeader(http.StatusBadRequest)
				default:
					http.NotFound(w, r)
				}
			}))
			defer gateway.Close()
			for _, full := range []bool{false, true} {
				var out bytes.Buffer
				c := newCLI(&out, ioDiscard{})
				c.baseURL = gateway.URL
				args := []string{"contextlattice", "finish", "reviewed archive", "--success", "--session-id", "sess-build", "--agent", "builder", "--agent-id", "builder_test", "--project", "alpha"}
				if full {
					args = append(args, "--full")
				}
				err := c.run(args)
				if err == nil {
					t.Fatal("unconfirmed outcome reported as successful")
				}
				var response struct {
					OK       bool                                    `json:"ok"`
					Findings []struct{ Reason, Code, Detail string } `json:"findings"`
				}
				if decodeErr := json.Unmarshal(out.Bytes(), &response); decodeErr != nil || response.OK || len(response.Findings) != 1 {
					t.Fatalf("unexpected completion result %s (err %v)", out.String(), err)
				}
				f := response.Findings[0]
				if f.Reason != "outcome_report_request_failed" {
					t.Fatalf("lost existing failure reason %#v", f)
				}
				if tc.hint == "" {
					if f.Code != "" || f.Detail != "" || err.Error() != "context pack outcome report did not complete" {
						t.Fatalf("unexpected failure classification %#v %v", f, err)
					}
				} else if f.Code != tc.code || !strings.Contains(f.Detail, tc.hint) || !strings.Contains(err.Error(), f.Detail) {
					t.Fatalf("missing actionable guidance %#v %v", f, err)
				}
				printed := out.String() + err.Error()
				for _, unexpected := range []string{"untrusted-gateway-text", "unconfirmed-gateway-outcome", "third_party_extension"} {
					if strings.Contains(printed, unexpected) {
						t.Fatalf("echoed %q in failure output", unexpected)
					}
				}
			}
			pending := asMap(caller.readSessionState("alpha")["latest_context_pack_quality"])
			if posts.Load() != 2 || events.Load() != 0 || asBool(pending["reported"]) || pending["sample_id"] != "cpq_archive" {
				t.Fatalf("expected one report per attempt and no completion, posts=%d events=%d pending=%v", posts.Load(), events.Load(), pending)
			}
		})
	}
}
