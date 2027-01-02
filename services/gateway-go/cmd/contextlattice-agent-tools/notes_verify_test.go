package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func savedNoteReview(t *testing.T, args ...string) []byte {
	t.Helper()
	data, err := localNotesCLI(t, append([]string{"ask", "--project", "harbor"}, args...)...)
	if err != nil {
		t.Fatal(err)
	}
	localNote(t, "Saved.json", string(data))
	return data
}

func recheckNotes(t *testing.T, query string, files ...string) []string {
	t.Helper()
	args := []string{"verify", "--project", "harbor", "--review", "Saved.json", "--query", query}
	for _, name := range files {
		args = append(args, "--file", name)
	}
	return args
}

func checkReviewCounts(t *testing.T, args []string, result string, files, quotes, omitted int) {
	t.Helper()
	data, err := localNotesCLI(t, args...)
	if err != nil {
		t.Fatal(err)
	}
	var report map[string]any
	if json.Unmarshal(data, &report) != nil || report["schema_id"] != "contextlattice.notes.verify.v1" || report["ok"] != true ||
		report["result"] != result || report["files_checked"] != float64(files) || report["excerpts_checked"] != float64(quotes) ||
		report["omitted_matches"] != float64(omitted) || report["scope"] != "snapshot_and_ranked_prefix" {
		t.Fatalf("unexpected result: %s", data)
	}
	for _, s := range []string{"harbor", "dispatch", ".md", "Saved", "evidence", "selection_sha256", "snapshot_sha256"} {
		if bytes.Contains(data, []byte(s)) {
			t.Fatalf("repeated private input or stable fingerprint: %s", data)
		}
	}
}

func rejectNoteCheck(t *testing.T, args []string, reason string) {
	t.Helper()
	data, err := localNotesCLI(t, args...)
	if err == nil || len(data) != 0 || !strings.Contains(err.Error(), reason) {
		t.Fatalf("want failure %q without a report, got %q %v", reason, data, err)
	}
	for _, s := range []string{"harbor", "dispatch", "Manifest", "Hold", "Saved", "private detail"} {
		if strings.Contains(err.Error(), s) {
			t.Fatalf("repeated input: %v", err)
		}
	}
}

func TestNotesVerifyRechecksAnUnquotedFileAndTheExpectedQuestion(t *testing.T) {
	t.Chdir(t.TempDir())
	localNote(t, "Manifest.md", "\uFEFF# Dock\r\n\r\nHold dispatch.\r\nAsk first.")
	localNote(t, "log/Day.md", "Sunny.")
	saved := savedNoteReview(t, "--file", "Manifest.md", "--file", "log/Day.md", "--query", "dispatch", "--pretty")
	if bytes.Contains(saved, []byte("Day.md")) {
		t.Fatal("fixture should have an uncited file")
	}
	args := recheckNotes(t, "dispatch", "log/Day.md", "Manifest.md")
	checkReviewCounts(t, append(args, "--pretty"), "review", 2, 1, 0)
	rejectNoteCheck(t, recheckNotes(t, "dispatch", "Manifest.md"), "selection")
	localNote(t, "Day.md", "Sunny.")
	rejectNoteCheck(t, recheckNotes(t, "dispatch", "Day.md", "Manifest.md"), "selection")
	rejectNoteCheck(t, recheckNotes(t, "dispatch today", "log/Day.md", "Manifest.md"), "question")
	other := append([]string(nil), args...)
	other[2] = "another"
	rejectNoteCheck(t, other, "project")
	localNote(t, "log/Day.md", "Cancel dispatch.")
	rejectNoteCheck(t, args, "changed")
	localNote(t, "log/Day.md", "Sunny.")
	checkReviewCounts(t, args, "review", 2, 1, 0)
	localNote(t, "Manifest.md", "# Dock\n\nHold dispatch.\nAsk first.")
	rejectNoteCheck(t, args, "changed")
	if now, err := os.ReadFile("Saved.json"); err != nil || !bytes.Equal(saved, now) {
		t.Fatal("review changed")
	}
}

func TestNotesVerifyChecksTheReturnedPrefixAndReportsGaps(t *testing.T) {
	t.Chdir(t.TempDir())
	var text strings.Builder
	for i := range 10 {
		fmt.Fprintf(&text, "Hold dispatch %d.\n\n", i)
	}
	localNote(t, "Manifest.md", text.String())
	for _, limit := range []int{1, 3, 6, 8} {
		savedNoteReview(t, "--query", "dispatch", "--file", "Manifest.md", "--limit", fmt.Sprint(limit), "--max-bytes", "32768")
		checkReviewCounts(t, recheckNotes(t, "dispatch", "Manifest.md"), "review", 1, limit, 10-limit)
	}
	savedNoteReview(t, "--query", "snow", "--file", "Manifest.md")
	checkReviewCounts(t, recheckNotes(t, "snow", "Manifest.md"), "no_match", 1, 0, 0)
	localNote(t, "Manifest.md", "Hold dispatch. "+strings.Repeat("A note. ", 240))
	savedNoteReview(t, "--query", "dispatch", "--file", "Manifest.md", "--max-bytes", "2048")
	checkReviewCounts(t, recheckNotes(t, "dispatch", "Manifest.md"), "budget_too_small", 1, 0, 1)
}

func TestNotesVerifyComparesEachFieldWithoutTrustingASavedCheck(t *testing.T) {
	t.Chdir(t.TempDir())
	localNote(t, "Manifest.md", "# Dock\nHold dispatch.\n\nDelay dispatch.")
	saved := savedNoteReview(t, "--query", "dispatch", "--file", "Manifest.md")
	args := recheckNotes(t, "dispatch", "Manifest.md")
	change := func(fn func(map[string]any, []any)) {
		t.Helper()
		var obj map[string]any
		if err := json.Unmarshal(saved, &obj); err != nil {
			t.Fatal(err)
		}
		fn(obj, obj["evidence"].([]any))
		data, err := json.Marshal(obj)
		if err != nil {
			t.Fatal(err)
		}
		localNote(t, "Saved.json", string(data))
		rejectNoteCheck(t, args, "")
	}
	for k, v := range map[string]any{"schema_id": "plan", "observed_at": "yesterday", "bytes_read": 1, "matched_passages": 1, "query_terms": 2, "passages": 3, "omitted_passages": 1, "omitted_matches": 1, "source_count": 2, "result": "no_match", "checked": true, "project": "another", "snapshot_sha256": "invalid", "evidence": nil} {
		change(func(obj map[string]any, _ []any) { obj[k] = v })
	}
	for k, v := range map[string]any{"file": "private detail.md", "line_start": 4, "line_end": 4, "citation": "Manifest.md:4", "sha256": strings.Repeat("e", 64), "text": "Start dispatch.", "heading": "Boat", "matched_terms": 2, "checked": true} {
		change(func(_ map[string]any, rows []any) { rows[0].(map[string]any)[k] = v })
	}
	change(func(_ map[string]any, rows []any) { rows[0], rows[1] = rows[1], rows[0] })
	change(func(obj map[string]any, _ []any) { delete(obj, "omitted_matches") })
	// Browser annotations describe how a review was made. They do not certify it.
	localNote(t, "Saved.json", strings.Replace(string(saved), "{", `{"reader":"browser","sample":true,"typed_file":"Manifest.md",`, 1))
	checkReviewCounts(t, args, "review", 1, 2, 0)
}

func TestNotesVerifyRequiresOneExplicitReadableReview(t *testing.T) {
	t.Chdir(t.TempDir())
	localNote(t, "Manifest.md", "Hold dispatch.")
	saved := string(savedNoteReview(t, "--query", "dispatch", "--file", "Manifest.md"))
	args := recheckNotes(t, "dispatch", "Manifest.md")
	checkReviewCounts(t, args, "review", 1, 1, 0)
	for _, bad := range []string{"", "null", "[]", saved + saved,
		strings.Replace(saved, "{", "{\"query\":\"dispatch\",", 1),
		strings.Replace(saved, "\"file\":", "\"file\":\"Manifest.md\",\"file\":", 1),
		strings.Repeat(" ", notesFileBytes) + saved, "\xff" + saved,
		strings.Replace(saved, "\"query\":", "{\"query\":", 1),
		strings.Replace(saved, "\"query\":\"dispatch\"", "\"query\":[[[0]]]", 1)} {
		localNote(t, "Saved.json", bad)
		rejectNoteCheck(t, args, "")
	}
	localNote(t, "Saved.json", saved)
	localNote(t, ".hidden.json", saved)
	localNote(t, "Saved.txt", saved)
	invalid := []string{"", "../Saved.json", ".hidden.json", "Saved.txt", filepath.Join(t.TempDir(), "Saved.json")}
	if os.Symlink("Saved.json", "Link.json") == nil {
		invalid = append(invalid, "Link.json")
	}
	for _, file := range invalid {
		other := append([]string(nil), args...)
		other[4] = file
		rejectNoteCheck(t, other, "")
	}
	for _, extra := range [][]string{{"--review", "Saved.json"}, {"--query", "dispatch"}, {"--project", "harbor"}, {"--limit", "1"}, {"--max-bytes", "2048"}, {"--snapshot", "no"}} {
		rejectNoteCheck(t, append(args, extra...), "")
	}
	for _, i := range []int{1, 3, 5, 7} {
		rejectNoteCheck(t, append(append([]string(nil), args[:i]...), args[i+2:]...), "")
	}
}
