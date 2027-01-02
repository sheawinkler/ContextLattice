package main

import (
	"fmt"
	"testing"
)

func TestRetrievalReceiptTokenOverlap(t *testing.T) {
	for _, tc := range []struct {
		left, right string
		want        float64
	}{
		{"", "Monday", 0},
		{"AT to on", "on", 0},
		{"Tide tide FERRY", "ferry Tide", 1},
		{"CAFÉ launch map", "map journal café", 0.5},
		{"one two three", "three", 1.0 / 3},
	} {
		a, b := retrievalReceiptTokenSet(tc.left), retrievalReceiptTokenSet(tc.right)
		for range 3 {
			if retrievalReceiptJaccard(a, b) != tc.want || retrievalReceiptJaccard(b, a) != tc.want {
				t.Fatalf("overlap changed for %q and %q", tc.left, tc.right)
			}
		}
	}
}

func BenchmarkRetrievalReceiptPlanning(b *testing.B) {
	for _, n := range []int{16, 64, retrievalReceiptMaxCandidates} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			original := make([]contextPackEvidenceItem, n)
			for i := range original {
				original[i] = contextPackEvidenceItem{
					Occurrence: i + 1, Kind: "decision", Project: "harbor",
					File:  fmt.Sprintf("review/%d.md", i),
					Text:  fmt.Sprintf("The harbor review for section %d records the arrival, tide and worksheet revision.", i),
					Score: 90, EstimatedTokens: 36,
				}
			}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				in := append([]contextPackEvidenceItem(nil), original...)
				if got := applyMemoryTrustPolicy(in); len(got.Eligible) != n {
					b.Fatalf("got %d of %d", len(got.Eligible), n)
				}
			}
		})
	}
}
