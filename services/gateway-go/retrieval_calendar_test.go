package main

import (
	"reflect"
	"strings"
	"testing"
)

func TestCalendarDaySurvivesCleanupAndEvidenceRanking(t *testing.T) {
	const query = "permit advice on 2032-02-29?"
	for _, literal := range []string{"2032-02-29", "(2032-02-29)", "2032-02-29:"} {
		if calendarDayLiteral(literal) != "2032-02-29" {
			t.Fatal(literal)
		}
	}
	for _, other := range []string{"2031-02-29", "2032-04-31", "0000-00-00", "2032-02-29T00:00:00Z", "2032-02-290", "run=2032-02-29", "date-2032-02-29"} {
		if calendarDayLiteral(other) != "" {
			t.Fatal(other)
		}
	}
	cleaned, changed := nativeQdrantPrimaryEmbeddingQuery("profile=sample "+query+" nonce=12345", 2)
	if !changed || cleaned != query {
		t.Fatalf("normalized to %q", cleaned)
	}
	if got, changed := nativeQdrantPrimaryEmbeddingQuery(query, 2); changed || got != query {
		t.Fatalf("rewrote day: %q", got)
	}
	exact := "Permit advice on 2032-02-29."
	sameYear := "Permit advice on 2032-02-28."
	if currentStateLexicalScore(query, "records", exact) <= currentStateLexicalScore(query, "records", sameYear) {
		t.Error("lexical lookup lost the day")
	}
	terms := contextPackRankingTerms(query)
	if lexicalEvidenceAlignment(terms, exact) <= lexicalEvidenceAlignment(terms, sameYear) {
		t.Error("context lookup only matched the year")
	}
	for _, query := range []string{"permit advice", "permit advice before 2032-02-29", "permit advice 2032-02-29 versus 2032-03-01", "2032-02-29T11:30:30Z permit advice"} {
		if !reflect.DeepEqual(synthesisPackQueryTokens(query), contextPackRankingTerms(query)) {
			t.Fatal(query)
		}
	}
}

func TestCalendarEvidenceSelectionPreservesScoresMembershipAndOrder(t *testing.T) {
	item := func(id, summary string, score float64) map[string]any {
		return map[string]any{"project": "studio", "file": id, "score": score, "summary": summary}
	}
	original := []map[string]any{
		item("a", "2031-06-15 Printed tickets for orchard visitors.", .91),
		item("b", "2031-06-12 Orchard freight permit previously reviewed.", .89),
		item("c", "2031-06-14 Orchard freight permit checklist.", .87),
		item("d", "2031-06-15 Studio closed.", .82),
		item("e", "On 2031-06-15, the orchard freight permit was issued.", .81),
		item("f", "2031-06-15 The orchard freight permit was signed.", .80),
	}
	before := cloneJSONValue(rowsToAny(original))
	for _, limit := range []int{0, 1, 3, 5, 6, 7} {
		rows := append([]map[string]any(nil), original...)
		retainCalendarEvidence(rows, limit, "Studio orchard freight permit on 2031-06-15", "studio")
		want := original
		if limit == 3 {
			want = []map[string]any{original[0], original[1], original[4], original[2], original[3], original[5]}
		}
		if !reflect.DeepEqual(rows, want) {
			t.Fatalf("unexpected ordering at limit %d", limit)
		}
	}
	if !reflect.DeepEqual(rowsToAny(original), before) {
		t.Fatal("selection changed input fields")
	}
}

func TestCalendarEvidenceRejectsCoincidenceAndUnclearDates(t *testing.T) {
	const query = "clinic supply status 2030-10-01"
	const matching = "2030-10-01 Clinic supply status confirmed."
	for _, tc := range []struct {
		query, project, body string
		score                float64
	}{
		{"clinic supply status since 2030-10-01", "lab", matching, .85},
		{"clinic supply status 2030-09-01 and 2030-10-01", "lab", matching, .85},
		{"clinic 2030-10-01", "lab", matching, .85},
		{"clinic supply status 17 2030-10-01", "lab", matching + " Ticket 18.", .85},
		{query, "other", matching, .85},
		{query, "lab", "2030-10-01 A different topic.", .85},
		{query, "lab", "2030-09-01 Clinic supply status changed on 2030-10-01.", .85},
		{query, "lab", "Clinic supply status changed.", .85},
		{query, "lab", "Clinic supply status 2030-10-010.", .85},
		{query, "lab", matching, .21},
	} {
		rows := []map[string]any{
			{"project": "lab", "score": .94, "summary": "Clinic supply status A"},
			{"project": "lab", "score": .90, "summary": "Clinic supply status B"},
			{"project": tc.project, "score": tc.score, "file": "clinic-supply-status-2030-10-01.md", "created_at": "2030-10-01T16:31:11Z", "summary": tc.body},
		}
		retainCalendarEvidence(rows, 2, tc.query, "lab")
		if rows[1]["file"] != nil {
			t.Fatalf("moved a distractor for %q: %#v", tc.query, rows[1])
		}
	}
}

func TestCalendarSearchKeepsWarningsAndDoesNotPromoteHeldRows(t *testing.T) {
	const query = "orchard permit 2030-03-29"
	makeRow := func(s string) map[string]any {
		return map[string]any{"project": "studio", "summary": s, "file": s, "score": .85}
	}
	for _, signal := range []string{"Do not issue", "Hold for verification", "Failed", "Two owners dispute the status", "Contradiction", "Must not approve", "Status unresolved"} {
		rows := []map[string]any{makeRow("first"), makeRow("prior decisions"), makeRow(signal), makeRow("other"), makeRow("2030-03-29 Orchard permit material")}
		retainCalendarEvidence(rows, 3, query, "studio")
		for i, want := range []string{"first", signal, "2030-03-29 Orchard permit material", "prior decisions", "other"} {
			if rows[i]["file"] != want {
				t.Fatalf("order for %q at %d: %v", signal, i, rows)
			}
		}
	}
	for _, field := range []string{"quarantined", "status", "score", "same_subject_only_in_topic", "no_safe_slot", "different_project"} {
		rows := []map[string]any{makeRow("first"), makeRow("generic"), makeRow("2030-03-29 Orchard permit material")}
		switch field {
		case "quarantined":
			rows[2][field] = true
		case "status":
			rows[2][field] = "superseded"
		case "score":
			delete(rows[2], "score")
		case "same_subject_only_in_topic":
			rows[2]["summary"] = "2030-03-29 General notes"
			rows[2]["topic_path"] = "orchard/permit"
		case "no_safe_slot":
			rows[1]["kind"] = "risk"
		case "different_project":
			rows[1]["project"] = "other"
		}
		retainCalendarEvidence(rows, 2, query, "studio")
		if rows[1]["file"] != "generic" {
			t.Fatal(field)
		}
	}
}

func TestCalendarAllocationAccountsForExactlyOneReplacement(t *testing.T) {
	lookup := lookupForDay("orchard permit 2030-03-29", "studio")
	makeItems := func(n int) []contextPackEvidenceItem {
		rows := make([]contextPackEvidenceItem, n)
		for i := range rows {
			rows[i] = contextPackEvidenceItem{Occurrence: i + 1, Project: "studio", Kind: "decision", Score: 92, Text: "2030-03-27 Earlier orchard permit decision.", EstimatedTokens: 10}
		}
		rows[n-1] = contextPackEvidenceItem{Occurrence: n, Project: "studio", Kind: "fact", Text: "2030-03-29 Orchard permit: blue.", EstimatedTokens: 12, CandidateID: "card", ContentDigest: "digest", WhySelected: []any{"file_provenance"}}
		return rows
	}
	for _, tc := range []struct {
		count, capacity, wantUsed int
		moved                     bool
	}{
		{14, 0, 142, true}, {17, 0, 162, true}, {17, 162, 162, true}, {17, 161, 160, false}, {17, 96, 92, true},
	} {
		items := makeItems(tc.count)
		for i, flag := range []string{"risk_or_contradiction_signal", "actionable_verification_signal"} {
			items[11-i].WhySelected = []any{flag}
		}
		items[8].Kind = "risk"
		items[7].Text = "2030-03-27 Do not approve this."
		items[6].Kind = "check"
		items[5].Text = "2030-03-27 Both statements conflict."
		budget := contextPackTokenBudget{Active: tc.capacity != 0, RankedEvidenceTokens: tc.capacity}
		baseline, _, _, _ := allocateContextPackEvidence(items, budget)
		selected, omitted, used, _ := lookup.allocate(items, budget)
		if used != tc.wantUsed {
			t.Fatalf("%+v: used %d", tc, used)
		}
		counted := 0
		moved := false
		for i, it := range selected {
			counted += it.EstimatedTokens
			if it.CandidateID == "card" && i < 12 {
				moved = true
				switch baseline[i].Occurrence {
				case 6, 7, 8, 9, 11, 12:
					t.Fatalf("lost protected item %d", baseline[i].Occurrence)
				}
				if it.ContentDigest != "digest" || !containsAnyInList(it.WhySelected, "requested_calendar_day") || !containsAnyInList(it.WhySelected, "file_provenance") {
					t.Fatal("lost selection provenance")
				}
			} else if it.Occurrence != baseline[i].Occurrence && i < 12 {
				t.Fatalf("%+v: replaced another card at %d", tc, i)
			}
		}
		if moved != tc.moved || used != counted || len(items[tc.count-1].WhySelected) != 1 {
			t.Fatalf("%+v: moved=%t used=%d counted=%d", tc, moved, used, counted)
		}
		all := map[int]bool{}
		for _, it := range append(selected, omitted...) {
			all[it.Occurrence] = true
		}
		if len(all) != len(items) || len(selected)+len(omitted) != len(items) {
			t.Fatal("dropped or repeated a candidate")
		}
	}
	for _, cond := range []string{"quarantined", "retracted", "no_date", "caution", "other_project", "current_matches", "unknown_date", "mixed_instant", "invisible"} {
		items := makeItems(17)
		q := lookup
		switch cond {
		case "quarantined":
			items[16].TrustAssessment = map[string]any{"quarantine": map[string]any{"quarantined": true}}
		case "retracted":
			items[16].Status = "retracted"
		case "no_date":
			for i := 0; i < 12; i++ {
				items[i].Text = "Orchard permit decision."
			}
		case "caution":
			for i := 0; i < 12; i++ {
				items[i].Text = "2030-03-27 Must not grant the orchard permit."
			}
		case "other_project":
			items[16].Project = "other"
		case "current_matches":
			items[2].Text = "2030-03-29 A second orchard permit decision."
		case "unknown_date":
			q = lookupForDay("orchard permit 2030-02-29", "studio")
		case "invisible":
			items[16].Text = strings.Repeat("entry ", 100) + items[16].Text
		case "mixed_instant":
			q = lookupForDay("orchard permit 2030-03-29 2030-04-11T07:00:00Z", "studio")
		}
		selected, omitted, used, _ := q.allocate(items, contextPackTokenBudget{})
		if !reflect.DeepEqual(selected, items[:16]) || !reflect.DeepEqual(omitted, items[16:]) || used != 160 {
			t.Fatal(cond)
		}
	}
}
