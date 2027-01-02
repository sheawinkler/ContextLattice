package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func localNotesCLI(t *testing.T, args ...string) ([]byte, error) {
	t.Helper()
	var out, quiet bytes.Buffer
	c := &cli{stdout: &out, stderr: &quiet}
	err := c.run(append([]string{"contextlattice", "notes"}, args...))
	if quiet.Len() != 0 {
		t.Fatal("unexpected diagnostic output")
	}
	return out.Bytes(), err
}

func localNote(t *testing.T, file, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestNotesPlanAndAskUseOnlySelectedRevisions(t *testing.T) {
	t.Chdir(t.TempDir())
	t.Setenv("CONTEXTLATTICE_CLI_OUTPUT", "compact")
	const name = "notes/Last review.md"
	const contents = "\ufeff---\r\ntitle: private metadata\r\n---\r\n# Port 14\r\n\r\nPostpone the transfer.\r\nSee [[check/Review#Status|status]] and [[Other]].\r\n\r\n~~~\r\ntransfer example\r\n~~~\r\n"
	localNote(t, name, contents)
	localNote(t, "check/Review.md", "## Status\n\nPort 14 transfer was cleared pending inspection.\n")
	localNote(t, "Other.md", "Prior mention of the transfer at Port 14.")
	planArgs := []string{"plan", "--project", "harbor", "--file", "check/Review.md", "--file", name}
	raw, err := localNotesCLI(t, planArgs...)
	if err != nil {
		t.Fatal(err)
	}
	var p notesPlan
	if err := json.Unmarshal(raw, &p); err != nil {
		t.Fatal(err)
	}
	if p.Schema != "contextlattice.notes.v1" || p.Mode != "plan" || p.SourceCount != 2 || p.Passages != 2 || p.Omitted != 2 || len(p.Sources) != 2 || p.Sources[1].File != name ||
		strings.Join(p.Sources[1].Links, ",") != "check/Review.md" || p.Sources[1].SHA256 != fmt.Sprintf("%x", sha256.Sum256([]byte(contents))) {
		t.Fatalf("incorrect source inventory: %+v", p)
	}
	if bytes.Contains(raw, []byte("Postpone")) || bytes.Contains(raw, []byte("transfer")) || bytes.Contains(raw, []byte("Other")) {
		t.Fatal("plan included unselected or body text")
	}
	ask := []string{"ask", "--project", "harbor", "--file", name, "--file", "check/Review.md", "--query", "Port 14 transfer", "--snapshot", p.Snapshot}
	data, err := localNotesCLI(t, ask...)
	if err != nil {
		t.Fatal(err)
	}
	var r noteReview
	if err := json.Unmarshal(data, &r); err != nil {
		t.Fatal(err)
	}
	if r.Selection != p.Selection || r.Snapshot != p.Snapshot || r.Result != "review" || r.Matched != 2 || len(r.Evidence) != 2 || r.LeftOut != 0 {
		t.Fatalf("wrong review: %+v", r)
	}
	hit := r.Evidence[1]
	if hit.Citation != name+":6-7" || hit.SHA256 != p.Sources[1].SHA256 || hit.Heading != "Port 14" || !strings.HasPrefix(hit.Text, "Postpone the transfer.\nSee ") {
		t.Fatalf("missing direct excerpt: %+v", hit)
	}
	if bytes.Contains(data, []byte("private metadata")) || bytes.Contains(data, []byte("transfer example")) || bytes.Contains(data, []byte("Prior mention")) {
		t.Fatal("out of scope text returned")
	}
	// The selection fingerprint is order independent, but project, file and
	// byte changes must all invalidate a caller-supplied snapshot.
	changed := append([]string(nil), ask...)
	changed[2] = "other"
	if got, err := localNotesCLI(t, changed...); err == nil || len(got) != 0 {
		t.Fatal("accepted different project")
	}
	changed = append([]string(nil), ask...)
	changed[4] = "Other.md"
	if got, err := localNotesCLI(t, changed...); err == nil || len(got) != 0 {
		t.Fatal("accepted different selection")
	}
	localNote(t, name, "Changed after plan.")
	if got, err := localNotesCLI(t, ask...); err == nil || len(got) != 0 || !strings.Contains(err.Error(), "snapshot") {
		t.Fatal("accepted changed file")
	}
}

func TestNotesQuerySharesSpaceAcrossTiedFiles(t *testing.T) {
	t.Chdir(t.TempDir())
	localNote(t, "A.md", strings.Repeat("Parcel 1048 release pending.\n\n", 100))
	localNote(t, "B.md", "Parcel 1048 release approved.\n")
	localNote(t, "C.md", "Parcel 10480 release signed.\n")
	raw, err := localNotesCLI(t, "ask", "--project", "coast", "--file", "A.md", "--file", "B.md", "--file", "C.md", "--query", "Parcel 1048 release", "--limit", "2")
	if err != nil {
		t.Fatal(err)
	}
	var r noteReview
	if err := json.Unmarshal(raw, &r); err != nil {
		t.Fatal(err)
	}
	if r.Matched != 101 || r.LeftOut != 99 || len(r.Evidence) != 2 || r.Evidence[0].File != "A.md" || r.Evidence[1].File != "B.md" {
		t.Fatalf("expected both files: %+v", r)
	}
}

func TestNotesAskHonorsWireBudgetWithoutCuttingParagraphs(t *testing.T) {
	t.Chdir(t.TempDir())
	phrase := "Harbor dye 3.5 確認"
	paragraph := phrase + " " + strings.Repeat("<&>", 330) + "\nPreserve this exception."
	localNote(t, "Inventory.md", paragraph+"\n\n"+phrase+"\n")
	args := []string{"ask", "--project", "port", "--file", "Inventory.md", "--query", phrase, "--pretty"}
	for _, tc := range []struct {
		budget, n int
		status    string
	}{{2048, 0, "budget_too_small"}, {12000, 2, "review"}} {
		data, err := localNotesCLI(t, append(args, "--max-bytes", fmt.Sprint(tc.budget))...)
		if err != nil || len(data) > tc.budget {
			t.Fatalf("budget=%d len=%d err=%v", tc.budget, len(data), err)
		}
		var r noteReview
		if err := json.Unmarshal(data, &r); err != nil {
			t.Fatal(err)
		}
		if r.Result != tc.status || len(r.Evidence) != tc.n || r.LeftOut != 2-tc.n || (tc.n > 0 && r.Evidence[0].Text != paragraph) {
			t.Fatalf("unexpected status=%s omitted=%d", r.Result, r.LeftOut)
		}
	}
	raw, err := localNotesCLI(t, "ask", "--project", "port", "--file", "Inventory.md", "--query", "Harbor dye 3.51")
	if err != nil || !bytes.Contains(raw, []byte("no_match")) || bytes.Contains(raw, []byte("Preserve this")) {
		t.Fatal("substituted another version")
	}
}

func TestNotesRejectsMissingAndUnselectedInputsAsAUnit(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	localNote(t, "notes/current.md", "Port decision 4.")
	localNote(t, "notes/Bad.md", string([]byte{0xff, 0xfe}))
	localNote(t, "notes/zero.md", "bad\x00data")
	localNote(t, "notes/Large.md", strings.Repeat("x", notesFileBytes+1))
	localNote(t, "notes/Count.md", strings.Repeat("small\n\n", notesPassageLimit+1))
	localNote(t, ".internal.md", "Not part of the project")
	localNote(t, "notes/Other.txt", "Not markdown")
	selection := []string{"plan", "--project", "atlas", "--file", "notes/current.md"}
	invalid := []string{"../outside.md", "notes/current.md", "notes/CURRENT.md", filepath.Join(root, "notes/current.md"), ".internal.md", "notes/Other.txt", "notes/Bad.md", "notes/zero.md", "notes/Large.md", "notes/Count.md", "notes/Missing.md", "notes/../current.md", "notes/*.md"}
	if os.Symlink("notes", "alias") == nil {
		invalid = append(invalid, "alias/current.md")
	}
	if os.Symlink(filepath.Join("notes", "current.md"), "linked.md") == nil {
		invalid = append(invalid, "linked.md")
	}
	for _, p := range invalid {
		data, err := localNotesCLI(t, append(selection, "--file", p)...)
		if err == nil || len(data) > 0 || strings.Contains(err.Error(), p) {
			t.Fatalf("did not reject selection cleanly: %s", p)
		}
	}
	for _, args := range [][]string{
		{"ask", "--file", "notes/current.md", "--query", "decision"},
		{"plan", "--project", "user"},
		{"plan", "--project", "other/project", "--file", "notes/current.md"},
		{"ask", "--project", "user", "--file", "notes/current.md", "--query", "decision", "--snapshot", ""},
		{"ask", "--project", "user", "--file", "notes/current.md", "--query", "decision", "--limit", "9"},
		{"ask", "--project", "user", "--file", "notes/current.md", "--query", "decision", "--max-bytes", "50000"},
		{"plan", "--project", "user", "--file", "notes/current.md", "--write"},
	} {
		if data, err := localNotesCLI(t, args...); err == nil || len(data) > 0 {
			t.Fatal("accepted invalid arguments")
		}
	}
}

func TestNotesLeavesOutSensitiveAndAmbiguousMaterial(t *testing.T) {
	t.Chdir(t.TempDir())
	// No credential value is required to recognize an assignment.
	localNote(t, "Ports.md", "Harbor planning [[Log]] [[missing]] [[A/Log|meeting]].\n\n<!-- old\nHarbor draft -->\n\nHarbor password: [removed]\n\n```markdown\nHarbor code\n```\n")
	localNote(t, "A/Log.md", "# A\n\nCheck the pier.")
	localNote(t, "B/Log.md", "# B\n\nInspect the dock.")
	opts, err := parseNotesOptions("ask", []string{"--project", "atlas", "--file", "A/Log.md", "--file", "B/Log.md", "--file", "Ports.md", "--query", "Harbor"})
	if err != nil {
		t.Fatal(err)
	}
	plan, rows, err := prepareNotes(opts)
	if err != nil {
		t.Fatal(err)
	}
	plan.indexLinks(rows)
	if plan.Omitted != 3 || strings.Join(plan.Sources[2].Links, ",") != "A/Log.md" {
		t.Fatalf("ambiguous or excluded rows: %+v", plan)
	}
	review, err := selectNoteExcerpts(opts, plan, rows)
	if err != nil || len(review.Evidence) != 1 || !strings.HasPrefix(review.Evidence[0].Text, "Harbor planning") {
		t.Fatal("missing selected review")
	}
}

func TestNotesPlanGivesBoundedReasonsWithoutSkippedText(t *testing.T) {
	t.Chdir(t.TempDir())
	localNote(t, "Report.md", "# Monitoring\n\n`/readyz` returns 503 until indexing finishes.\n\nSee `/readyz` and `/local/draft`.\n\nDraft\u202e excerpt.\n\n"+strings.Repeat("<!-- skip -->\n", 10))
	args := []string{"--project", "summit", "--file", "Report.md"}
	raw, err := localNotesCLI(t, append([]string{"plan"}, args...)...)
	if err != nil {
		t.Fatal(err)
	}
	var plan notesPlan
	if err = json.Unmarshal(raw, &plan); err != nil {
		t.Fatal(err)
	}
	source := plan.Sources[0]
	if plan.Omitted != 12 || source.Omitted != 12 || len(source.Skipped) != 8 || source.Passages != 1 ||
		source.Skipped[0] != (noteSkip{5, "withheld"}) || source.Skipped[1] != (noteSkip{7, "withheld"}) || source.Skipped[2] != (noteSkip{9, "comment"}) {
		t.Fatalf("wrong omission details: %+v", source)
	}
	if bytes.Contains(raw, []byte("draft")) || bytes.Contains(raw, []byte("indexing")) {
		t.Fatal("unexpected note content in plan")
	}
	raw, err = localNotesCLI(t, append([]string{"ask", "--query", "readyz 503"}, args...)...)
	if err != nil || !bytes.Contains(raw, []byte("indexing")) || bytes.Contains(raw, []byte("draft")) {
		t.Fatal("incorrect release readiness excerpt", err)
	}
}

func TestNotesKeepWrittenDayAndTimestampTogether(t *testing.T) {
	t.Chdir(t.TempDir())
	const earlier = "Crane ready 2026-11-01T23:05:00-07:00. Hold 15 parcels."
	const later = "Crane ready 2026-11-02T06:05:00Z."
	const requested = "Crane ready 2026-11-01T23:15:00-07:00."
	localNote(t, "Dock.md", earlier+"\n\n"+later+"\n\n"+requested+"\n\nCrane ready 2026-11-01T59:07:00-07:00.")
	for _, tc := range []struct {
		q, want string
		n       int
	}{
		{"Crane 2026-11-01", earlier, 2},
		{"Crane 2026-11-02", later, 1},
		{"Crane 2026-11-01T23:15:00-07:00", requested, 1},
		{"Crane 2026-11-01T23:15:00-06:00", "", 0},
		{"Crane 2026-11-01T23:15:00Z", "", 0},
	} {
		raw, err := localNotesCLI(t, "ask", "--project", "pier", "--file", "Dock.md", "--query", tc.q)
		if err != nil {
			t.Fatal(err)
		}
		var r noteReview
		if err := json.Unmarshal(raw, &r); err != nil {
			t.Fatal(err)
		}
		if r.TermCount != 2 || len(r.Evidence) != tc.n || (tc.n > 0 && r.Evidence[0].Text != tc.want) {
			t.Fatalf("query %q returned %+v", tc.q, r.Evidence)
		}
	}
}

func TestNotesRepeatedWordsCannotCrowdOutADifferentPassage(t *testing.T) {
	t.Chdir(t.TempDir())
	const release = "Release parcel 1048 after review."
	const hold = "Keep parcel 1048 on hold."
	args := []string{"ask", "--project", "harbor", "--query", "parcel 1048 release"}
	for i := 9; i >= 0; i-- {
		name := fmt.Sprintf("Copy-%d.md", i)
		text := "# Shipping\n\n" + release
		if i == 8 {
			text += "\n\n" + hold
		}
		localNote(t, name, text)
		args = append(args, "--file", name)
	}
	localNote(t, "Other.md", "Stop parcel 10480 release.")
	args = append(args, "--file", "Other.md")
	for _, limit := range []int{1, 2, 6, 8} {
		raw, err := localNotesCLI(t, append(args, "--limit", fmt.Sprint(limit))...)
		if err != nil {
			t.Fatal(err)
		}
		var r noteReview
		if err := json.Unmarshal(raw, &r); err != nil {
			t.Fatal(err)
		}
		if len(r.Evidence) != limit || r.Matched != 11 || r.LeftOut != 11-limit ||
			r.Evidence[0].Citation != "Copy-0.md:3" || r.Evidence[0].Text != release {
			t.Fatalf("limit %d changed count or strongest match: %+v", limit, r)
		}
		if limit > 1 && (r.Evidence[1].Citation != "Copy-8.md:5" || r.Evidence[1].Text != hold) {
			t.Fatalf("limit %d hid the different passage behind %s", limit, r.Evidence[1].Citation)
		}
		for i := 2; i < limit; i++ {
			if r.Evidence[i].Citation != fmt.Sprintf("Copy-%d.md:3", i-1) {
				t.Fatalf("limit %d changed repeat order at %d", limit, i)
			}
		}
	}
}

func TestNotesKeepHeadingsAndExactWordsDistinct(t *testing.T) {
	t.Chdir(t.TempDir())
	const base = "Hold order 58."
	localNote(t, "Phases.md", "# Previous\n\n"+base+"\n\n"+base+
		"\n\n# Confirmed\n\n"+base+"\n\nHold order 58?\n\nhold order 58.")
	raw, err := localNotesCLI(t, "ask", "--project", "store", "--query", "order 58", "--file", "Phases.md")
	if err != nil {
		t.Fatal(err)
	}
	var r noteReview
	if err := json.Unmarshal(raw, &r); err != nil {
		t.Fatal(err)
	}
	if len(r.Evidence) != 5 || r.LeftOut != 0 {
		t.Fatalf("lost sources: %+v", r)
	}
	for i, line := range []int{3, 9, 11, 13, 5} {
		if r.Evidence[i].Start != line {
			t.Fatalf("entry %d, want original line %d, got %d", i, line, r.Evidence[i].Start)
		}
	}
}
