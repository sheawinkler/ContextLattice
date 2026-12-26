package main

import (
	"fmt"
	"reflect"
	"sync"
	"testing"
	"time"
)

func TestSynthesisSparseCandidatesFollowWritesAndTime(t *testing.T) {
	s := synthesisFixture(220, false)
	now := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	put := func(c temporalClaim) {
		s.mu.Lock()
		defer s.mu.Unlock()
		c.searchText = temporalClaimSearchText(c)
		s.setClaimLocked(c)
	}
	check := func(at time.Time, limit int) []temporalClaim {
		selectRows := func() []temporalClaim {
			return s.synthesisClaims("contextlattice", "ops/ship", "cobalt rollout", nil, at, limit)
		}
		got := selectRows()
		s.synthesis.Store(nil)
		want := selectRows()
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("incremental and cold selection diverged at %s", at)
		}
		return got
	}
	rows := check(now, 32)
	slot := s.synthesis.Load()
	if slot == nil || len(slot.ids) != 2 || len(rows) != 2 {
		t.Fatal("missing sparse candidates")
	}
	other := s.claims["other-000100"]
	other.Statement = "cobalt rollout"
	other.ValidFrom = now.Add(time.Hour).Format(time.RFC3339)
	put(other)
	if s.synthesis.Load() != slot {
		t.Fatal("ordinary write discarded the slot")
	}
	if got := check(now, 32); len(got) != 3 || got[2].Status != "pending" {
		t.Fatal("pending record lost")
	}
	for _, at := range []time.Time{now.Add(time.Hour), now, now.Add(time.Hour)} {
		check(at, 3)
	}
	other.Statement = "different"
	put(other)
	if len(check(now, 32)) != 2 {
		t.Fatal("replaced record still selected")
	}
	c := s.claims["opponent"]
	c.Contradicts = nil
	put(c)
	if len(check(now, 32)) != 1 {
		t.Fatal("old reverse edge survived")
	}
	other.Contradicts = []string{"anchor"}
	put(other)
	if got := check(now, 2); len(got) != 2 || got[1].ClaimID != other.ClaimID {
		t.Fatal("new reverse edge lost")
	}
	s.mu.Lock()
	s.maxClaims = 2
	s.trimLocked()
	s.mu.Unlock()
	if s.synthesis.Load() != nil {
		t.Fatal("eviction retained candidates")
	}
	check(now, 32)
}

func TestSynthesisCandidatesScopeAndOverflow(t *testing.T) {
	s := synthesisFixture(230, false)
	lookup := func(p, topic, q, f string) []temporalClaim {
		return s.synthesisClaims(p, topic, q, []any{map[string]any{"text": f}}, time.Time{}, 32)
	}
	if len(lookup("other", "ops/ship", "cobalt", "")) != 0 || len(lookup("contextlattice", "ops/ship", "cobalt", "")) != 2 {
		t.Fatal("wrong project")
	}
	if len(lookup("contextlattice", "ops/shipping", "cobalt", "")) != 0 || len(lookup("contextlattice", "ops/ship", "missing", "cobalt")) != 2 {
		t.Fatal("topic or findings omitted")
	}
	if len(lookup("contextlattice", "ops/ship", "archival", "")) != 32 || len(lookup("contextlattice", "ops/ship", "archival", "")) != 32 {
		t.Fatal("dense fallback truncated")
	}
	s.synthesis.Store(nil)
	if len(lookup("contextlattice", "ops/ship", "unknown", "")) != 0 {
		t.Fatal("token mismatch")
	}
	for i := 0; i <= synthesisCandidateLimit; i++ {
		c := s.claims[fmt.Sprintf("other-%06d", i)]
		if i == synthesisCandidateLimit {
			c.Statement = "unknown"
			c.searchText = temporalClaimSearchText(c)
		}
		s.setClaimLocked(c)
	}
	if s.synthesis.Load() != nil || len(lookup("contextlattice", "ops/ship", "unknown", "")) != 1 {
		t.Fatal("overflow hid the first match")
	}
	a, _ := synthesisCandidateKey("a", "b", [][]string{{"alphabet", "gamma"}})
	b, _ := synthesisCandidateKey("a", "b", [][]string{{"alphabet"}, {"gamma"}})
	if a == b {
		t.Fatal("token grouping collapsed")
	}
}

func TestSynthesisMidSizedReverseSet(t *testing.T) {
	s := synthesisFixture(260, false)
	for i := 0; i < 48; i++ {
		c := s.claims[fmt.Sprintf("other-%06d", i)]
		c.CausedBy = []string{"anchor"}
		s.setClaimLocked(c)
	}
	for i := 0; i < 2; i++ {
		rows := s.synthesisClaims("contextlattice", "ops/ship", "cobalt", nil, time.Time{}, 32)
		if len(rows) != 32 || rows[1].ClaimID != "opponent" || rows[2].ClaimID != "other-000000" {
			t.Fatal("incomplete reverse set")
		}
	}
}

func TestSynthesisInterleavedReadersAndWrites(t *testing.T) {
	s := synthesisFixture(220, false)
	c := s.claims["other-000001"]
	c.Statement = "cobalt"
	c.searchText = temporalClaimSearchText(c)
	var wg sync.WaitGroup
	for _, q := range []string{"cobalt", "archival", "cobalt", "unknown"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 60; i++ {
				rows := s.synthesisClaims("contextlattice", "ops/ship", q, nil, time.Time{}, 32)
				if q == "cobalt" && (len(rows) < 2 || rows[0].ClaimID != "anchor" || rows[1].ClaimID != "opponent") {
					t.Error("lost dispute")
					return
				}
			}
		}()
	}
	for i := 0; i < 60; i++ {
		s.mu.Lock()
		s.setClaimLocked(c)
		s.mu.Unlock()
	}
	wg.Wait()
}

func BenchmarkSynthesisRepeatedAndAlternating(b *testing.B) {
	for _, mode := range []string{"repeat", "alternating", "withWrite", "rotatingWrite", "dense"} {
		b.Run(mode, func(b *testing.B) {
			s := synthesisFixture(10000, mode == "dense")
			c := s.claims["other-000000"]
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if mode == "rotatingWrite" {
					c = s.claims[fmt.Sprintf("other-%06d", i%10000)]
				}
				if mode == "withWrite" || mode == "rotatingWrite" {
					s.mu.Lock()
					s.setClaimLocked(c)
					s.mu.Unlock()
				}
				q := "cobalt rollout"
				if mode == "alternating" && i%2 == 0 {
					q = "cobalt"
				}
				s.synthesisClaims("contextlattice", "ops/ship", q, nil, time.Time{}, 32)
			}
		})
	}
}
