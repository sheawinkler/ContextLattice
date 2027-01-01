package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestClipTextPreservesUTF8AndByteLimit(t *testing.T) {
	for _, s := range []string{"✈️ trip", "日本語", "a🙂b", "éclair", "trim me", "unfinished\xe2\x82"} {
		for n := 0; n <= len(s)+4; n++ {
			got := clipText(s, n)
			if !utf8.ValidString(got) || len(got) > n || (utf8.ValidString(s) && strings.ContainsRune(got, utf8.RuneError)) {
				t.Fatalf("clipText(%q,%d) produced %q", s, n, got)
			}
		}
	}
	if got := clipText("abcdef", 5); got != "ab..." {
		t.Fatalf("ASCII result %q", got)
	}
	if got := clipSummary(strings.Repeat("a", 395)+"€ remainder", 400); got != strings.Repeat("a", 395)+"..." {
		t.Fatal("split summary rune")
	}
}

func TestMemoryCurrentStateEscapedSummaryRestart(t *testing.T) {
	for _, mode := range []string{"normal", "tampered", "after_marker", "after_manifest_rename"} {
		t.Run(mode, func(t *testing.T) {
			t.Setenv("GO_MEMORY_STORE_BACKGROUND_HYDRATION_ENABLED", "false")
			t.Setenv("CONTEXTLATTICE_OWNER_ONLY_MIGRATION_STARTUP_BUDGET_MILLIS", "5000")
			store, _ := newExactStateBoundaryTestStore(t)
			const project = "alpha"
			const file = "notes/continuity.md"
			const original = "literal \\ufffd, valid \ufffd, incomplete LEGACY_BYTES..."
			const expected = "literal \\ufffd, valid \ufffd, incomplete \ufffd\ufffd..."
			key := memoryStoreKey(project, file)
			shard := memoryCurrentStateShardForKey(key)
			entry := memoryStoreEntry{Project: project, FileName: file, Summary: original, CreatedAt: nowUTCISO(), EventID: "unchanged"}
			if !store.applyCurrentStateEntryLocked(entry) {
				t.Fatal("legacy fixture rejected")
			}
			// Build the pre-upgrade JSON representation explicitly. A newer Go
			// encoder may already emit literal replacement runes for invalid input.
			legacy := func(b []byte) []byte { return bytes.Replace(b, []byte("LEGACY_BYTES"), []byte(`\ufffd\ufffd`), 1) }
			rows, err := json.Marshal([]memoryCurrentStateDigestRow{{Key: key, State: store.currentState[key]}})
			if err != nil {
				t.Fatal(err)
			}
			oldDigest := "sha256:" + sha256Hex(string(legacy(rows)))
			store.currentStateShardPayloads[shard] = legacy(store.currentStateShardPayloads[shard])
			store.currentStateShardDigests[shard] = oldDigest
			store.currentStateProjectShardDigests[project][shard] = oldDigest
			store.currentKeyIndexGeneration[project] = 17
			store.currentTopicIndexGeneration[project] = 17
			if err := store.persistCurrentStateShardLocked(shard); err != nil {
				t.Fatal(err)
			}
			read := func(path string) []byte {
				b, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				return b
			}
			path := store.currentStateShardPath(shard)
			raw := read(path)
			if !bytes.Contains(raw, []byte(`\ufffd\ufffd...`)) {
				t.Fatal("fixture missing escaped replacement")
			}
			if mode == "tampered" {
				before := read(store.currentStateGenerationPath())
				changed := bytes.Replace(raw, []byte("unchanged"), []byte("different"), 1)
				if err := os.WriteFile(path, changed, 0600); err != nil {
					t.Fatal(err)
				}
				if _, err := newMemoryStoreFromEnv(); !errors.Is(err, errCurrentStateDigestMismatch) {
					t.Fatalf("unexpected result %v", err)
				}
				if !bytes.Equal(before, read(store.currentStateGenerationPath())) || !bytes.Equal(changed, read(path)) {
					t.Fatal("rewrote unverified data")
				}
				return
			}
			if mode != "normal" {
				injected := errors.New("simulated interruption")
				store.memoryCurrentStateTransactionFault = func(event string) error {
					if event == mode {
						return injected
					}
					return nil
				}
				if err := store.loadCurrentState(); !errors.Is(err, errMemoryCurrentStateTransactionCommitted) || !strings.Contains(err.Error(), injected.Error()) {
					t.Fatalf("missed interruption: %v", err)
				}
			}
			for i := 0; i < 2; i++ {
				next, err := newMemoryStoreFromEnv()
				if err != nil {
					t.Fatal(err)
				}
				state := next.currentState[key]
				if !next.isEnabled() || state.Entry.Summary != expected || state.Entry.EventID != "unchanged" || next.currentKeyIndexGeneration[project] != 17 || next.currentTopicIndexGeneration[project] != 17 {
					t.Fatal("lost content or changed generation")
				}
				if !bytes.Equal(normalizeEscapedReplacements(raw), read(path)) {
					t.Fatal("unexpected shard rewrite")
				}
			}
		})
	}
}
