package main

import (
	"context"
	"strings"
	"testing"
)

func rollupRevisionStore(t *testing.T, indexed string) *memoryStore {
	t.Helper()
	t.Setenv("GO_MEMORY_STORE_ROLLUP_CACHE_TTL_SECS", "600")
	t.Setenv("GO_MEMORY_STORE_ROLLUP_USE_HISTORY_INDEX", indexed)
	return newExactReadTestStore(t)
}

func putRollupRevision(t *testing.T, m *memoryStore, project, path, file, text string) {
	t.Helper()
	if _, _, err := m.put(normalizedWrite{
		project: project, fileName: file, topicPath: path, content: text,
		agentID: project + "-writer", sessionID: project + "-session",
	}); err != nil {
		t.Fatal(err)
	}
}

func revisionTopic(t *testing.T, page map[string]any, project, path string) map[string]any {
	t.Helper()
	for _, v := range page["topics"].([]any) {
		row := v.(map[string]any)
		if row["project"] == project && row["path"] == path {
			return row
		}
	}
	t.Fatalf("missing %s/%s from %#v", project, path, page)
	return nil
}

func TestRollupRevisionInvalidatesGlobalAndProjectPages(t *testing.T) {
	for _, indexed := range []string{"false", "true"} {
		t.Run(indexed, func(t *testing.T) {
			m := rollupRevisionStore(t, indexed)
			read := func(project string, cold, ephemeral bool) map[string]any {
				return m.topicRollupsWithOptions(context.Background(), project, 1, 100, 0, cold, ephemeral)
			}
			putRollupRevision(t, m, "beech", "notes/review", "notes/report.md", "delay publication")
			putRollupRevision(t, m, "beechwood", "archive", "notes/other.md", "another topic")
			for _, project := range []string{"", "beech", "beechwood"} {
				for _, flag := range []bool{false, true} {
					read(project, flag, flag)
					if read(project, flag, flag)["cache"] != "hit" {
						t.Fatalf("missing warmed cache for %q", project)
					}
				}
			}
			putRollupRevision(t, m, "beech", "notes/review", "notes/report.md", "cancel publication")
			for _, flag := range []bool{false, true} {
				if read("beechwood", flag, flag)["cache"] != "hit" {
					t.Fatal("unrelated project evicted")
				}
				for _, project := range []string{"", "beech"} {
					row := revisionTopic(t, read(project, flag, flag), "beech", "notes/review")
					joined := strings.ToLower(strings.Join(anyToStringSlice(row["summarySnippets"]), " "))
					if !strings.Contains(joined, "cancel publication") || strings.Contains(joined, "delay publication") {
						t.Fatalf("wrong revision after warm %q read: %q", project, joined)
					}
				}
			}
		})
	}
}

func TestRollupRevisionDiscardsLateCacheFill(t *testing.T) {
	m := rollupRevisionStore(t, "true")
	_, epoch, ok := m.getTopicRollupCache("", 1, false, false)
	if ok {
		t.Fatal("cold store already has aggregate")
	}
	putRollupRevision(t, m, "bay", "notes/review", "notes/report.md", "pause delivery")
	m.putTopicRollupCache("", 1, false, false, nil, 0, epoch)
	if _, _, hit := m.getTopicRollupCache("", 1, false, false); hit {
		t.Fatal("a late fill restored an obsolete empty page after the write")
	}
	page := m.topicRollupsWithOptions(context.Background(), "", 1, 50, 0, false, false)
	revisionTopic(t, page, "bay", "notes/review")
}

func TestRollupRevisionRollbackRetainsPreviousPages(t *testing.T) {
	m := rollupRevisionStore(t, "true")
	putRollupRevision(t, m, "bay", "notes/review", "notes/report.md", "pause delivery")
	for _, scope := range []string{"", "bay"} {
		m.topicRollupsWithOptions(context.Background(), scope, 1, 50, 0, false, false)
	}
	m.mu.Lock()
	snapshot := m.captureCurrentStateMutationSnapshotLocked(memoryStoreKey("bay", "notes/report.md"), "bay", "notes/review")
	m.invalidateTopicRollupCacheLocked("bay")
	m.restoreCurrentStateMutationSnapshotLocked(snapshot)
	m.mu.Unlock()
	for _, scope := range []string{"", "bay"} {
		page := m.topicRollupsWithOptions(context.Background(), scope, 1, 50, 0, false, false)
		if page["cache"] != "hit" {
			t.Fatalf("missing cached page after rollback for %q", scope)
		}
		revisionTopic(t, page, "bay", "notes/review")
	}
}
