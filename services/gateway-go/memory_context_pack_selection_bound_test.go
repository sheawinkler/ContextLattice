package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestContextPackSelectionReceiptsMatchVisibleRows(t *testing.T) {
	for _, count := range []int{0, 1, 15, 16, 17, 38, 128, 129} {
		for _, capacity := range []int{0, 250, 3200, 12000} {
			t.Run(fmt.Sprintf("%d/%d", count, capacity), func(t *testing.T) {
				rows := make([]any, 0, count)
				for i := 0; i < count; i++ {
					rows = append(rows, map[string]any{
						"project": "harbor", "source": "workbook", "file": fmt.Sprintf("arrival-%d.md", i),
						"text":      fmt.Sprintf("Harbor arrival %d requires a revised manifest.", i),
						"timestamp": "2026-08-05T09:15:00Z",
					})
				}
				budget := contextPackTokenBudget{Active: capacity > 0, RankedEvidenceTokens: capacity}
				allocation := contextPackRankedEvidenceWithLearningAt(
					"harbor arrival", map[string]any{"project": "harbor", "relevant_decisions": rows},
					budget, contextPackLearnedActivationDecision{}, time.Date(2026, 8, 5, 16, 0, 0, 0, time.UTC),
				)
				visible := map[string]bool{}
				used := 0
				for _, row := range allocation.RankedEvidence {
					item := anyMap(row)
					id := anyToString(item["candidate_id"])
					if id == "" || visible[id] {
						t.Fatal("missing or repeated candidate identity in this fixture")
					}
					visible[id] = true
					used += anyToInt(item["estimated_tokens"], 0)
				}
				if len(visible) > 16 || (capacity == 12000 && len(visible) != min(16, count)) {
					t.Fatalf("unexpected visible count %d", len(visible))
				}
				trace := allocation.DecisionTrace
				seen := map[string]bool{}
				for _, d := range contextPackAnyList(trace["decisions"]) {
					entry := anyMap(d)
					id := anyToString(entry["candidate_id"])
					decision := anyToString(entry["decision"])
					if seen[id] || strings.HasPrefix(decision, "selected") != visible[id] ||
						(!visible[id] && !strings.HasPrefix(decision, "omitted")) {
						t.Fatalf("decision %s inconsistent with %d visible rows", decision, len(visible))
					}
					seen[id] = true
				}
				if len(seen) != min(count, retrievalReceiptMaxCandidates) || len(seen) != len(allocation.EligibleItems) ||
					len(allocation.SelectedItems) != len(visible) || len(allocation.OmittedItems) != len(seen)-len(visible) ||
					len(allocation.OmittedHighValueRefs) != min(8, len(allocation.OmittedItems)) {
					t.Fatal("allocation lost a processed row or a bounded omission")
				}
				if used != allocation.UsedTokensEstimate || used != anyToInt(allocation.TokenBudget["used_tokens_estimate"], -1) ||
					len(visible) != anyToInt(allocation.TokenBudget["selected_count"], -1) ||
					(capacity != 0 && used > capacity) {
					t.Fatal("charged for invisible evidence or exceeded the token budget")
				}
				if count > 16 && capacity == 12000 {
					if got := anyToString(anyMap(trace["marginal_stop"])["reason"]); got != "ranked_candidate_limit_reached" {
						t.Fatalf("wrong reason for omitted rows with ample room: %s", got)
					}
				}
			})
		}
	}
}

// Protected items can arrive in a different order from their final scores.
// Stopping the first pass after 16 items would change the reader's first result.
func TestContextPackSelectionRanksBeforeBounding(t *testing.T) {
	items := make([]contextPackEvidenceItem, 17)
	for i := range items {
		items[i] = contextPackEvidenceItem{
			CandidateID: fmt.Sprintf("choice-%02d", i), Score: 90, EstimatedTokens: 25, Kind: "decision",
		}
	}
	items[16].Score = 101
	items[16].EstimatedTokens = 34
	selected, omitted, used, level := allocateContextPackEvidence(items, contextPackTokenBudget{Active: true, RankedEvidenceTokens: 2048})
	if len(selected) != 16 || selected[0].CandidateID != "choice-16" ||
		len(omitted) != 1 || omitted[0].CandidateID != "choice-15" ||
		used != 15*25+34 || level == "none" {
		t.Fatalf("unexpected selection or budget: %d selected, %d omitted, %d tokens", len(selected), len(omitted), used)
	}
}
