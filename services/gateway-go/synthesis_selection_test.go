package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func synthesisFixture(n int, dense bool) *temporalClaimStore {
	s := &temporalClaimStore{enabled: true, claims: make(map[string]temporalClaim, n+2)}
	seed := func(c temporalClaim) {
		c.Project, c.TopicPath, c.Status = "contextlattice", "ops/ship/linux", "active"
		c.searchText = temporalClaimSearchText(c)
		s.claims[c.ClaimID] = c
	}
	for i := 0; i < n; i++ {
		statement := "unrelated archival report"
		if dense {
			statement = "archival report on cobalt"
		}
		seed(temporalClaim{ClaimID: fmt.Sprintf("other-%06d", i), Statement: statement, Confidence: 0.99})
	}
	seed(temporalClaim{ClaimID: "anchor", Statement: "cobalt rollout cleared", Confidence: 0.42})
	seed(temporalClaim{ClaimID: "opponent", Statement: "stop pending audit", Confidence: 0.31, Contradicts: []string{"anchor"}})
	return s
}

func TestSynthesisBuriedOpposition(t *testing.T) {
	t.Setenv("CONTEXTLATTICE_TEMPORAL_CLAIMS_ENABLED", "true")
	t.Setenv("CONTEXTLATTICE_TEMPORAL_CLAIMS_PATH", filepath.Join(t.TempDir(), "claims.ndjson"))
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/retrieval/query" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"results":[{"project":"contextlattice","file":"notes/rollout.md","source":"qdrant","score":0.94,"summary":"decision: cobalt rollout cleared","topic_path":"ops/ship/linux","timestamp":"2026-06-01T00:00:00Z"}],"warnings":[]}`)
	}))
	defer backend.Close()
	s := newTestServer(t, backend.URL)
	s.temporalClaims = synthesisFixture(201, false)
	gateway := httptest.NewServer(buildMux(s))
	defer gateway.Close()
	for _, path := range []string{"/memory/synthesis-pack/v2", "/tools/synthesis_pack_v2"} {
		t.Run(path, func(t *testing.T) {
			response := postJSONForTest(t, gateway.URL+path, `{"project":"contextlattice","query":"cobalt rollout","topic_path":"ops/ship","limit":8,"retrieval_mode":"balanced"}`)
			assertBoundaryContractPassed(t, synthesisPackV2ContractID, response)
			assertBoundaryJSONUnderLimit(t, synthesisPackV2ContractID, response)
			pack := anyMap(response["synthesis_pack"])
			rows := contextPackAnyList(pack["temporal_claims"])
			if len(rows) != 2 || len(contextPackAnyList(pack["contradictions"])) != 1 || anyMap(pack["decision_gate"])["decision"] == "act" {
				t.Fatalf("got %d temporal rows, %d contradictions, decision %v", len(rows), len(contextPackAnyList(pack["contradictions"])), anyMap(pack["decision_gate"])["decision"])
			}
			for _, raw := range contextPackAnyList(pack["proof_claims"]) {
				claim := anyMap(raw)
				if claim["proof_status"] == "contested" && causalBridgeTestRefIDPresent(claim["support"], "anchor") && causalBridgeTestRefIDPresent(claim["opposition"], "opponent") {
					return
				}
			}
			t.Fatal("missing contested proof with both references")
		})
	}
}

func BenchmarkSynthesisSelection(b *testing.B) {
	for _, n := range []int{2, 201, 10000} {
		for _, dense := range []bool{false, true} {
			b.Run(fmt.Sprintf("n%d/dense%t", n, dense), func(b *testing.B) {
				s := synthesisFixture(n, dense)
				findings := []any{map[string]any{"text": "decision cobalt rollout cleared"}}
				now := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
				b.ReportAllocs()
				for b.Loop() {
					_ = s.synthesisClaims("contextlattice", "ops/ship", "cobalt rollout", findings, now, 32)
				}
			})
		}
	}
}

func TestSynthesisCurrentPairSurvivesDenseCutoff(t *testing.T) {
	for _, n := range []int{31, 32, 201} {
		s := synthesisFixture(n, false)
		for i := 0; i < 80; i++ {
			id := fmt.Sprintf("edge-%03d", i)
			s.claims[id] = temporalClaim{ClaimID: id, Project: "contextlattice", TopicPath: "ops/ship", Statement: "outage", CausedBy: []string{"anchor"}, Confidence: 1}
		}
		findings := []any{map[string]any{"text": "cobalt rollout", "file": "notes/rollout.md"}}
		for range 8 {
			rows := s.synthesisClaims("contextlattice", "ops/ship", "unrelated archival report", findings, time.Time{}, 32)
			if len(rows) != 32 || rows[0].ClaimID != "anchor" || rows[1].ClaimID != "opponent" {
				t.Fatalf("n=%d pair lost or unstable", n)
			}
			proof, _ := proofClaimsFromSynthesis("contextlattice", findings, rows)
			if len(proof) != 1 || anyMap(proof[0])["proof_status"] != "contested" {
				t.Fatalf("n=%d missing dispute", n)
			}
			gate := proofSynthesisDecisionGate(map[string]any{"decision": "act"}, proof, proofContradictionSummary(rows), map[string]any{"claim_support_rate": 1})
			if gate["decision"] != "verify" {
				t.Fatalf("n=%d unsafe gate %v", n, gate)
			}
		}
	}
}

func TestSynthesisTemporalBoundariesAndVisibility(t *testing.T) {
	s := synthesisFixture(32, true)
	now := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	a, b := s.claims["anchor"], s.claims["opponent"]
	a.Contradicts = []string{"opponent"}
	b.Contradicts = nil
	b.ValidFrom = now.Format(time.RFC3339)
	b.ValidTo = now.Add(time.Hour).Format(time.RFC3339)
	s.claims["anchor"], s.claims["opponent"] = a, b
	for _, tc := range []struct {
		at   time.Time
		want int
	}{{now.Add(-time.Nanosecond), 0}, {now, 1}, {now.Add(time.Hour), 0}} {
		rows := s.synthesisClaims("contextlattice", "ops/ship", "cobalt rollout", nil, tc.at, 32)
		if n := len(proofContradictionSummary(rows)); n != tc.want {
			t.Fatalf("as of %v: %d current disputes", tc.at, n)
		}
	}
	if s.claims["anchor"].Contradicts[0] != "opponent" || s.claims["opponent"].Status != "active" {
		t.Fatal("projection changed stored claim")
	}
	if len(s.synthesisClaims("contextlattice", "ops/ship", "go", nil, now, 32)) != 0 || len(s.synthesisClaims("", "ops/ship", "rollout", nil, now, 32)) != 0 {
		t.Fatal("empty terms or absent project matched ledger")
	}
	rows := s.synthesisClaims("contextlattice", "ops/ship", "go", []any{map[string]any{"text": "rollout"}}, now, 32)
	if len(rows) != 2 {
		t.Fatalf("tokenless query displaced finding, got %d", len(rows))
	}
}

func TestSynthesisScopeAndMissingLinks(t *testing.T) {
	s := synthesisFixture(201, false)
	delete(s.claims, "opponent")
	a := s.claims["anchor"]
	a.Contradicts = []string{"hidden-sibling", "hidden-missing"}
	a.CausedBy = []string{"hidden-project", "cause"}
	a.Supersedes = []string{"hidden-branch"}
	s.claims["anchor"] = a
	for id, scope := range map[string][2]string{"hidden-sibling": {"contextlattice", "ops/shipping"}, "hidden-project": {"other", "ops/ship"}, "hidden-branch": {"contextlattice", "ops"}, "hidden-inbound": {"other", "ops/ship/linux"}} {
		s.claims[id] = temporalClaim{ClaimID: id, Project: scope[0], TopicPath: scope[1], Statement: "hidden-content cobalt rollout", Contradicts: []string{"anchor"}}
	}
	s.claims["cause"] = temporalClaim{ClaimID: "cause", Project: "contextlattice", TopicPath: "ops/ship", Statement: "signoff"}
	rows := s.synthesisClaims("contextlattice", "ops/ship", "cobalt rollout", nil, time.Time{}, 32)
	if len(rows) != 2 || rows[1].ClaimID != "cause" {
		t.Fatalf("expected anchor and its visible cause, got %d rows", len(rows))
	}
	proof, _ := proofClaimsFromSynthesis("contextlattice", []any{map[string]any{"file": "evidence.md", "text": "cobalt rollout"}}, rows)
	conflicts := proofContradictionSummary(rows)
	if len(conflicts) != 1 || len(proof) != 1 || anyMap(proof[0])["proof_status"] != "contested" {
		t.Fatal("unresolved target lost")
	}
	pack := map[string]any{"temporal_claims": synthesisClaimMaps(rows), "proof_claims": proof, "contradictions": conflicts, "causal_chains": proofCausalChains(rows)}
	response := map[string]any{"synthesis_pack": pack, "project": "contextlattice", "query": "cobalt rollout"}
	data, err := json.Marshal([]any{response, proofSynthesisReferencePrompt(pack), buildAgentPacket(response, nil, "synthesis_pack_v2")})
	if err != nil || strings.Contains(string(data), "hidden-") {
		t.Fatal("unselected ID or content in projection", err)
	}
	if len(s.claims["anchor"].CausedBy) != 2 {
		t.Fatal("projection modified original links")
	}
}
