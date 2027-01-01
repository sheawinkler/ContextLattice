package main

import (
	"context"
	"fmt"
	"testing"
)

func denseCurrentStateIndex(size int) *memoryStore {
	entries := make([]memoryStoreEntry, 0, size+1)
	for i := 0; i < size; i++ {
		created := "2026-01-02T12:00:00Z"
		if i%2 == 1 {
			created = "2026-03-03T12:00:00Z"
		}
		if i == 0 {
			created = "invalid"
		}
		entries = append(entries, memoryStoreEntry{
			Project: "atlas", FileName: fmt.Sprintf("notes/report-%05d.md", i),
			EventID: fmt.Sprintf("revision-%05d", i), TopicPath: "archive/ports/east",
			Summary: "  Harbor clearance granted on 2026-04-17.  ", CreatedAt: created, Lifecycle: "durable",
		})
	}
	entries = append(entries, memoryStoreEntry{
		Project: "atlas", FileName: "notes/sibling.md", EventID: "sibling",
		TopicPath: "archive/ports/west", Summary: "Harbor clearance granted on 2026-04-17.", Lifecycle: "durable",
	})
	return currentStateSearchTestStore(entries...)
}

func TestCurrentStateSearchCapsRowsWithoutClippingCounts(t *testing.T) {
	m := denseCurrentStateIndex(320)
	for _, limit := range []int{1, 8, 100, 111} {
		// The exact results fill the page. A sibling qualifies, but is never shown.
		rows, s, err := m.searchCurrentStateRowsWithAncestorFallback(context.Background(), "harbor clearance", "atlas", "archive/ports/east", limit, false, false, 400, .6, .6)
		want := minInt(limit, 100)
		if err != nil || len(rows) != want || cap(rows) > want {
			t.Fatalf("limit=%d len=%d cap=%d err=%v", limit, len(rows), cap(rows), err)
		}
		if s.Matched != 321 || s.Scanned != 321 || s.ExactMatched != 320 || s.AncestorMatched != 1 || !s.ScopeExhaustive || s.AncestorUsed || s.AncestorDepth != 0 {
			t.Fatalf("incorrect accounting at limit=%d: %+v", limit, s)
		}
		for i, row := range rows {
			file := fmt.Sprintf("notes/report-%05d.md", i*2+1)
			if row["file"] != file || row["retrieval_scope"] != currentStateRetrievalScopeExact || row["summary"] != "Harbor clearance granted on 2026-04-17." || row["retrieval_ancestor_prefix"] != nil {
				t.Fatalf("limit=%d row=%d expected %s, got %#v", limit, i, file, row)
			}
		}
	}
}

func TestCurrentStateSearchRetainsNearestEligibleLevel(t *testing.T) {
	var entries []memoryStoreEntry
	for i, topic := range []string{"archive/ports/east", "archive/ports/c", "archive/ports/a", "archive/ports/b", "archive/old"} {
		entries = append(entries, memoryStoreEntry{
			Project: "atlas", FileName: fmt.Sprintf("notes/%s.md", topic), TopicPath: topic,
			Summary: "Harbor clearance", CreatedAt: fmt.Sprintf("2026-02-0%dT08:00:00Z", i+1), Lifecycle: "durable",
		})
	}
	// Exact rows stay first even at a lower score. The nearest ancestor level
	// is sorted by score and path, independently of creation time.
	entries[0].Summary = "Harbor update"
	entries[3].Summary = "Clearance update at the harbor"
	m := currentStateSearchTestStore(entries...)
	for _, limit := range []int{2, 3, 9} {
		rows, s, err := m.searchCurrentStateRowsWithAncestorFallback(context.Background(), "harbor clearance", "atlas", "archive/ports/east", limit, false, false, 2, .3, .3)
		if err != nil || len(rows) != minInt(limit, 4) || s.AncestorMatched != 4 || !s.AncestorUsed || s.AncestorDepth != 1 || s.AncestorPrefix != "archive/ports" {
			t.Fatalf("limit=%d scope=%+v len=%d err=%v", limit, s, len(rows), err)
		}
		for i, row := range rows {
			want := []string{"east", "a", "c", "b"}[i]
			if row["file"] != "notes/archive/ports/"+want+".md" {
				t.Fatalf("row %d: %#v", i, row)
			}
		}
	}
}

func TestCurrentStateLexicalScoreIsolatesEachSummary(t *testing.T) {
	for _, q := range []string{"harbor clearance", "harbor clearance 2026-04-17", "2026-05-12T13:04:00Z", "最終報告"} {
		scorer := prepareCurrentStateQuery(q).forTopic("archive/ports")
		scratch := make(map[string]struct{})
		for i := 0; i < 2; i++ {
			if got := scorer.score(q, scratch); got != 1 {
				t.Fatalf("missing phrase %q: %f", q, got)
			}
			if got := scorer.score("unrelated freight", scratch); got != 0 {
				t.Fatalf("leaked previous tokens for %q: %f", q, got)
			}
		}
	}
}

func BenchmarkCurrentStateSearchBroadMatches(b *testing.B) {
	m := denseCurrentStateIndex(10000)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rows, s, err := m.searchCurrentStateRows(context.Background(), "harbor clearance", "atlas", "archive/ports/east", 8, false, false)
		if err != nil || len(rows) != 8 || s.Matched != 10000 {
			b.Fatalf("unexpected rows=%d stats=%+v err=%v", len(rows), s, err)
		}
	}
}
