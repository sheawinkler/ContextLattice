package main

import (
	"reflect"
	"testing"
	"time"
)

func TestSynthesisStaticPrefix(t *testing.T) {
	s := synthesisFixture(500, false)
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	query := func(n int, at time.Time) []temporalClaim {
		return s.synthesisClaims("contextlattice", "ops/ship", "archival", nil, at, n)
	}
	// A nonmatching link source still prevents the shortcut.
	query(32, now)
	if s.synthesis.Load() != nil {
		t.Fatal("cached a linked overflow")
	}
	op := s.claims["opponent"]
	op.Contradicts = nil
	s.setClaimLocked(op)
	first := query(4, now)
	if len(first) != 4 || first[0].ClaimID != "other-000000" || first[3].ClaimID != "other-000003" {
		t.Fatal("bad tie break")
	}
	short := s.synthesis.Load()
	if short == nil || short.coveredLimit != 4 || len(short.ids) != 4 {
		t.Fatal("bad prefix")
	}
	full := query(32, now)
	slot := s.synthesis.Load()
	if len(full) != 32 || !reflect.DeepEqual(first, full[:4]) || slot == short || slot == nil || slot.coveredLimit != 32 {
		t.Fatal("larger read was truncated")
	}
	if !reflect.DeepEqual(full[:1], query(1, now.Add(time.Hour))) || !reflect.DeepEqual(full, query(32, now)) || slot != s.synthesis.Load() {
		t.Fatal("smaller limit changed the prefix")
	}

	put := func(c temporalClaim) {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.setClaimLocked(c)
		if s.synthesis.Load() != nil {
			t.Fatal("write preserved static prefix")
		}
	}
	winner := full[0]
	winner.Confidence = .1
	put(winner)
	if got := query(32, now); got[0].ClaimID != full[1].ClaimID || got[31].ClaimID != "other-000032" {
		t.Fatal("replacement did not promote omitted row")
	}
	outsider := s.claims["other-000400"]
	outsider.Confidence = 1
	outsider.ValidFrom = now.Add(time.Hour).Format(time.RFC3339)
	put(outsider)
	if query(32, now)[0].ClaimID == outsider.ClaimID || s.synthesis.Load() != nil {
		t.Fatal("cached pending match")
	}
	if query(32, now.Add(time.Hour))[0].ClaimID != outsider.ClaimID {
		t.Fatal("missed effective date")
	}
	outsider.ValidFrom = ""
	outsider.ValidTo = now.Add(time.Hour).Format(time.RFC3339)
	put(outsider)
	if query(32, now)[0].ClaimID != outsider.ClaimID || query(32, now.Add(time.Hour))[0].ClaimID == outsider.ClaimID || s.synthesis.Load() != nil {
		t.Fatal("missed expiry")
	}
	outsider.ValidTo = ""
	outsider.UpdatedAt = "2000-01-01T00:00:00Z"
	put(outsider)
	if query(32, now)[0].ClaimID != outsider.ClaimID || s.synthesis.Load() == nil {
		t.Fatal("expected static winner")
	}
	s.mu.Lock()
	s.evictClaimLocked(outsider)
	s.mu.Unlock()
	if s.synthesis.Load() != nil || query(32, now)[0].ClaimID == outsider.ClaimID {
		t.Fatal("eviction retained a stale winner")
	}
	op.Contradicts = []string{full[1].ClaimID}
	put(op)
	if got := query(32, now); s.synthesis.Load() != nil || got[1].ClaimID != "opponent" {
		t.Fatal("reverse dispute appeared after cache fill")
	}
}
