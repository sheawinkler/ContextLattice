package main

import (
	"slices"
	"testing"
	"time"
)

func TestTemporalAtCapacityEvictsOnlyOldest(t *testing.T) {
	s := synthesisFixture(220, false)
	for id, c := range s.claims {
		c.UpdatedAt = "2026-12-24T00:00:00Z"
		if id == "opponent" {
			c.UpdatedAt = "2025-01-01T00:00:00Z"
			c.SessionID = "witness"
		}
		s.setClaimLocked(c)
	}
	s.maxClaims = len(s.claims)
	query := func() []temporalClaim {
		return s.synthesisClaims("contextlattice", "ops/ship", "cobalt", nil, time.Time{}, 32)
	}
	if len(query()) != 2 {
		t.Fatal("missing initial pair")
	}
	before := s.proofRevision
	key := temporalClaimProofIndexKey("contextlattice", "witness")
	if !slices.Contains(s.proofSessionIndex[key], "opponent") {
		t.Fatal("missing starting proof")
	}
	next := s.claims["opponent"]
	next.ClaimID = "next"
	next.UpdatedAt = "2026-12-25T00:00:00Z"
	s.setClaimLocked(next)
	s.trimLocked()
	if len(s.claims) != s.maxClaims || s.proofRevision != before+2 || slices.Contains(s.proofSessionIndex[key], "opponent") {
		t.Fatal("receipt or proof drift")
	}
	if _, exists := s.claims["opponent"]; exists {
		t.Fatal("oldest row retained")
	}
	slot := s.synthesis.Load()
	if slot == nil || slices.Contains(slot.ids, "opponent") || !slices.Contains(slot.ids, "next") {
		t.Fatal("invalid incremental selection after trim")
	}
	if rows := query(); len(rows) != 2 || rows[1].ClaimID != "next" {
		t.Fatal("new reverse edge disappeared")
	}
	s.maxClaims--
	s.trimLocked()
	if len(s.claims) != s.maxClaims || s.claims["next"].ClaimID != "next" {
		t.Fatal("tie handling dropped newer record")
	}
	s.maxClaims = 1
	s.trimLocked()
	if len(s.claims) != 1 || s.claims["next"].ClaimID != "next" {
		t.Fatal("bulk trim changed order")
	}
}

func BenchmarkTemporalAtCapacity(b *testing.B) {
	s := synthesisFixture(9998, false)
	s.maxClaims = len(s.claims)
	for id, c := range s.claims {
		c.UpdatedAt = "2026-12-25T00:00:00Z"
		s.claims[id] = c
	}
	c := temporalClaim{ClaimID: "old", Project: "contextlattice", TopicPath: "ops/ship", UpdatedAt: "2025-01-01T00:00:00Z"}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		s.setClaimLocked(c)
		s.trimLocked()
	}
	if _, found := s.claims[c.ClaimID]; found || len(s.claims) != s.maxClaims {
		b.Fatal("wrong retention count", len(s.claims))
	}
}
