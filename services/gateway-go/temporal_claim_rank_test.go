package main

import (
	"fmt"
	"math/rand"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"
)

// Materialize all eligible claims. Keep both ranking and selection independent
// from the production shortlist, including its final tie breaker.
func allTemporalMatches(s *temporalClaimStore, q temporalClaimQuery) []temporalClaim {
	rows := []temporalClaim{}
	terms := synthesisPackQueryTokens(q.Query)
	for _, c := range s.claims {
		status := temporalClaimStatusAt(c, q.AsOf)
		if q.Project != "" && !strings.EqualFold(q.Project, c.Project) ||
			q.Subject != "" && !strings.Contains(strings.ToLower(c.Subject), strings.ToLower(q.Subject)) ||
			q.Predicate != "" && c.Predicate != strings.ToLower(q.Predicate) ||
			q.Status != "" && status != q.Status ||
			status == "expired" && !q.IncludeExpired ||
			status == "superseded" && !q.IncludeSuperseded ||
			status == "retracted" && q.Status != "retracted" && !q.IncludeRetracted ||
			temporalClaimTermScore(c, terms) == 0 {
			continue
		}
		if !q.KeepStoredStatus {
			c.Status = status
		}
		rows = append(rows, c)
	}
	sort.Slice(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		x, y := temporalClaimTermScore(a, terms), temporalClaimTermScore(b, terms)
		if x != y {
			return x > y
		}
		if a.Confidence != b.Confidence {
			return a.Confidence > b.Confidence
		}
		if a.UpdatedAt != b.UpdatedAt {
			return a.UpdatedAt > b.UpdatedAt
		}
		return a.ClaimID < b.ClaimID
	})
	return rows[:min(len(rows), max(1, min(q.Limit, 200)))]
}

func temporalRankFixture(n int) *temporalClaimStore {
	s := &temporalClaimStore{enabled: true, claims: make(map[string]temporalClaim, n)}
	rng := rand.New(rand.NewSource(4811))
	for _, i := range rng.Perm(n) {
		id := fmt.Sprintf("id-%05d", i)
		c := temporalClaim{ClaimID: id, Project: "kelvin", Subject: "Policy", Predicate: "requires", Status: "active",
			Object:     []string{"review", "review changes", "approval", "review changes"}[i%4],
			Confidence: float64(rng.Intn(4)) / 4, UpdatedAt: fmt.Sprintf("2026-03-%02dT00:00:00Z", 1+rng.Intn(3))}
		c.searchText = temporalClaimSearchText(c)
		s.claims[id] = c
	}
	return s
}

func TestTemporalRankMatchesFullSort(t *testing.T) {
	at := time.Date(2026, 3, 22, 0, 0, 0, 0, time.UTC)
	for _, n := range []int{0, 1, 2, 20, 199, 200, 201, 1207} {
		s := temporalRankFixture(n)
		original := make(map[string]temporalClaim, n)
		for id, c := range s.claims {
			switch id[len(id)-1] {
			case '0':
				c.ValidTo = at.Format(time.RFC3339)
			case '1':
				c.ValidFrom = at.Add(time.Nanosecond).Format(time.RFC3339Nano)
			case '2':
				c.Status = "retracted"
			case '3':
				c.Status = "superseded"
			case '4':
				c.Project = "other"
			case '5':
				c.ValidFrom = at.Format(time.RFC3339)
			case '6':
				c.Status = "expired"
			case '7':
				c.Predicate = "blocks"
				c.searchText = ""
			}
			s.claims[id] = c
			original[id] = c
		}
		for _, limit := range []int{-1, 1, 2, 20, 200, 201} {
			for _, q := range []temporalClaimQuery{
				{}, {Project: "KELVIN", Query: "review changes"}, {Subject: "OLIC", Predicate: "REQUIRES"},
				{IncludeExpired: true, IncludeRetracted: true, IncludeSuperseded: true},
				{Status: "retracted"}, {Status: "expired", IncludeExpired: true, KeepStoredStatus: true},
				{Status: "pending"}, {Query: "missing"},
			} {
				q.Limit = limit
				q.AsOf = at
				got, want := s.query(q), allTemporalMatches(s, q)
				if !reflect.DeepEqual(got, want) {
					t.Fatalf("n=%d query=%+v differs from full ranking (lengths %d, %d)", n, q, len(got), len(want))
				}
			}
		}
		if !reflect.DeepEqual(s.claims, original) {
			t.Fatal("query mutated stored status")
		}
	}
}

func TestTemporalRankTiesAtCutoff(t *testing.T) {
	s := temporalRankFixture(1024)
	for id, c := range s.claims {
		c.Confidence = 1
		c.UpdatedAt = ""
		s.claims[id] = c
	}
	for _, limit := range []int{1, 20, 200} {
		got := s.query(temporalClaimQuery{Limit: limit})
		if len(got) != limit {
			t.Fatalf("got %d, want %d", len(got), limit)
		}
		for i, c := range got {
			if c.ClaimID != fmt.Sprintf("id-%05d", i) {
				t.Fatalf("rank %d got %s", i, c.ClaimID)
			}
		}
	}
}

func BenchmarkTemporalRank(b *testing.B) {
	for _, size := range []int{0, 2, 200, 10000} {
		for _, limit := range []int{20, 200} {
			b.Run(fmt.Sprintf("n%d/k%d", size, limit), func(b *testing.B) {
				s := temporalRankFixture(size)
				q := temporalClaimQuery{Project: "kelvin", Limit: limit, AsOf: time.Date(2026, 3, 22, 0, 0, 0, 0, time.UTC)}
				b.ReportAllocs()
				for b.Loop() {
					if len(s.query(q)) != min(size, limit) {
						b.Fatal("wrong result count")
					}
				}
			})
		}
	}
}
