package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestNotesPlanReportsOnlySelectedNeighbors(t *testing.T) {
	t.Chdir(t.TempDir())
	t.Setenv("CONTEXTLATTICE_CLI_OUTPUT", "compact")
	localNote(t, "A/Start.md", "\ufeff# Atlas\r\n\r\nCheck the gate.\r\nSee [[Log]] and [[B/LOG#Notes|History]].\r\n\r\n[Next](Log.md#Held) [[Start]] ![[B/Log.md]] [[Unselected]].\r\n")
	localNote(t, "A/Log.md", "Read [details](Turn%20around.md).\n")
	localNote(t, "B/Log.md", "[[Start]]\n")
	localNote(t, "A/Turn around.md", "Follow up on [[Start]].\n")
	localNote(t, "Unselected.md", "Do not read.\n")
	files := []string{"--project", "atlas", "--file", "A/Turn around.md", "--file", "B/Log.md", "--file", "A/Start.md", "--file", "A/Log.md"}
	raw, err := localNotesCLI(t, append([]string{"plan"}, files...)...)
	if err != nil {
		t.Fatal(err)
	}
	var plan notesPlan
	if err := json.Unmarshal(raw, &plan); err != nil {
		t.Fatal(err)
	}
	for _, hidden := range []string{"Check the gate", "History", "Unselected", "Do not read", "Follow up"} {
		if strings.Contains(string(raw), hidden) {
			t.Fatal("plan discloses text or a name outside the selection")
		}
	}
	start := plan.Sources[1]
	if start.File != "A/Start.md" || start.UnresolvedLinks != 1 || start.AmbiguousLinks != 1 ||
		!slices.Equal(start.Links, []string{"A/Log.md", "B/Log.md"}) ||
		!slices.Equal(start.Backlinks, []string{"A/Turn around.md", "B/Log.md"}) ||
		!slices.Equal(start.LinkSites, []noteLinkSite{{"B/Log.md", 4, 2}, {"A/Log.md", 6, 1}}) {
		t.Fatalf("unexpected connections: %+v", start)
	}
	if !slices.Equal(plan.Sources[2].Backlinks, []string{"A/Log.md"}) ||
		!slices.Equal(plan.Sources[0].Backlinks, []string{"A/Start.md"}) {
		t.Fatal("lost a relative reference")
	}
	query := append([]string{"ask", "--query", "gate", "--snapshot", plan.Snapshot}, files...)
	review, err := localNotesCLI(t, query...)
	if err != nil {
		t.Fatal(err)
	}
	var result noteReview
	if err := json.Unmarshal(review, &result); err != nil || result.Matched != 1 || len(result.Evidence) != 1 || result.Evidence[0].File != start.File ||
		strings.Contains(string(review), "link_sites") || strings.Contains(string(review), "backlinks") {
		t.Fatal("relationships changed the evidence")
	}
}

func TestNotesPlanSkipsCodeAndUnsupportedReferences(t *testing.T) {
	t.Chdir(t.TempDir())
	text := "---\nlink: [[Ignore]]\n---\n# [[Ignore]]\n\n" +
		"An example ``[[Ignore]] `one`\n[[Ignore]]`` then [[Right]].\n" +
		"\\[[Ignore]] or `[skip](Ignore.md)`.\n\n" +
		"![picture](Ignore.md) [away](https://example.invalid/Ignore.md) [up](../Ignore.md)\n" +
		"<!-- [[Ignore]] -->\n\n~~~\n[[Ignore]]\n~~~\n\n" +
		"password: [removed] [[Ignore]]\n\n" +
		strings.Repeat("long ", 500) + "[[Ignore]]\n\n" +
		"Unclosed `[[Ignore]]\n\n" +
		"[yes](Right.md#section)\n"
	localNote(t, "Start.md", text)
	localNote(t, "Right.md", "Review")
	localNote(t, "Ignore.md", "Sample")
	raw, err := localNotesCLI(t, "plan", "--project", "atlas", "--file", "Start.md", "--file", "Ignore.md", "--file", "Right.md")
	if err != nil {
		t.Fatal(err)
	}
	var plan notesPlan
	if err := json.Unmarshal(raw, &plan); err != nil {
		t.Fatal(err)
	}
	src := plan.Sources[2]
	if !slices.Equal(src.LinkSites, []noteLinkSite{{"Right.md", 7, 2}}) ||
		src.UnresolvedLinks != 0 || len(plan.Sources[0].Backlinks) != 0 {
		t.Fatalf("unexpected relationship: %+v", src)
	}
}

func TestNotesPlanBoundsRepeatedLinksAndCountsEveryMention(t *testing.T) {
	p := notesPlan{Sources: []noteSource{{File: "A.md"}, {File: "B.md"}}}
	var paragraphs []notePassage
	for i := 0; i < 100; i++ {
		paragraphs = append(paragraphs, notePassage{File: "A.md", Start: 2*i + 1, Text: strings.Repeat("[[B]]", 400)})
	}
	p.indexLinks(paragraphs)
	if !slices.Equal(p.Sources[0].LinkSites, []noteLinkSite{{"B.md", 1, 40000}}) ||
		!slices.Equal(p.Sources[1].Backlinks, []string{"A.md"}) {
		t.Fatal("a repeated reference must use one location and one backlink")
	}
}
