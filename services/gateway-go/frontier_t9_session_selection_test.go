package main

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

func retainedHandoffFixture(count, history int) (*server, frontierT9ContinuityZeroRequest, []string) {
	store := &agentSessionStore{sessions: map[string]map[string]any{}, events: map[string][]map[string]any{}, maxKeep: count, idleTTL: time.Hour}
	now := nowUTCISO()
	for i := 0; i < count; i++ {
		id := fmt.Sprintf("sess_queue_%04d", i)
		store.order = append(store.order, id)
		store.sessions[id] = map[string]any{
			"id": id, "project": "harbor", "agent": "codex", "agent_id": "example", "status": "active", "updated_at": now, "branch": "main",
			"repo": "demo/harbor", "objective": "Record the approved scope.",
		}
		if i != 0 {
			store.sessions[id]["status"] = "completed"
		}
		for j := 0; j < history; j++ {
			store.events[id] = append(store.events[id], map[string]any{"type": "memory.checkpoint", "metadata": map[string]any{"commit": frontierT9TestCommit}})
		}
	}
	request := frontierT9ContinuityZeroRequest{Project: "harbor", Agent: "codex", AgentID: "example", Harness: "codex", RepositoryID: "demo/harbor", Branch: "main", Commit: frontierT9TestCommit}
	return &server{agentSessions: store}, request, []string{"demo/harbor", "harbor"}
}

func TestFrontierT9RetainedSessions(t *testing.T) {
	for _, size := range []int{128, 129, 512} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			s, q, repos := retainedHandoffFixture(size, 1)
			r := httptest.NewRequest("POST", "/memory/continuity-zero", nil)
			first := s.agentSessions.order[0]
			last := s.agentSessions.order[size-1]
			choice := s.frontierT9SelectSession(r, q, repos)
			if choice.Decision != "ready" || choice.Session["id"] != first {
				t.Errorf("older active task hidden: %s", choice.Decision)
			}
			s.agentSessions.sessions[last]["status"] = "active"
			choice = s.frontierT9SelectSession(r, q, repos)
			if choice.Decision != "abstain" || len(choice.Candidates) != 2 || choice.Candidates[0] != first || choice.Candidates[1] != last {
				t.Errorf("two eligible objectives returned %s, %d references", choice.Decision, len(choice.Candidates))
			}
			q.SessionID = first
			choice = s.frontierT9SelectSession(r, q, repos)
			if choice.Decision != "ready" || choice.Session["id"] != first {
				t.Fatal("explicit session not selected")
			}
			q.SessionID = ""
			s.agentSessions.sessions[first]["updated_at"] = time.Now().Add(-24 * time.Hour).UTC().Format(time.RFC3339)
			choice = s.frontierT9SelectSession(r, q, repos)
			if choice.Decision != "ready" || choice.Session["id"] != last {
				t.Fatal("stale row competed with active task")
			}
		})
	}
}

func TestFrontierT9SameNameOtherOwnerAndPinnedRevision(t *testing.T) {
	s, q, repos := retainedHandoffFixture(1, 1)
	r := httptest.NewRequest("POST", "/memory/continuity-zero", nil)
	row := s.agentSessions.sessions[s.agentSessions.order[0]]
	row["repo"] = "https://example.invalid/other/harbor.git"
	if s.frontierT9SelectSession(r, q, repos).Decision == "ready" {
		t.Error("local alias overrode a different repository owner")
	}
	row["repo"] = "demo/harbor"
	row["metadata"] = map[string]any{"commit": frontierT9TestCommit}
	s.agentSessions.events[s.agentSessions.order[0]][0]["metadata"] = map[string]any{"commit": strings.Repeat("c", 40)}
	if s.frontierT9SelectSession(r, q, repos).Decision == "ready" {
		t.Error("old session pin masked the checkpoint revision")
	}
}

func BenchmarkFrontierT9RetainedSelection(b *testing.B) {
	for _, size := range []int{32, 128, 512} {
		b.Run(fmt.Sprint(size), func(b *testing.B) {
			s, q, repos := retainedHandoffFixture(size, 128)
			s.agentSessions.sessions[s.agentSessions.order[0]]["status"] = "completed"
			s.agentSessions.sessions[s.agentSessions.order[size-1]]["status"] = "active"
			r := httptest.NewRequest("POST", "/memory/continuity-zero", nil)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if s.frontierT9SelectSession(r, q, repos).Decision != "ready" {
					b.Fatal("did not select current objective")
				}
			}
		})
	}
}

func TestFrontierT9SessionScopeAndSnapshot(t *testing.T) {
	s, q, repos := retainedHandoffFixture(4, 3)
	store := s.agentSessions
	ids := store.order
	for _, id := range ids {
		store.sessions[id]["status"] = "active"
	}
	store.sessions[ids[2]]["project"] = "other"
	store.sessions[ids[3]]["agent_id"] = "other"
	include := func(row map[string]any) bool { return row["id"] != ids[1] }
	result := store.selectContinuitySession(q, repos, include)
	if result.Decision != "ready" || result.Session["id"] != ids[0] || len(result.Events) != 3 {
		t.Fatalf("wrong scope: %s", result.Decision)
	}
	result.Session["id"] = "changed"
	result.Events[1]["type"] = "changed"
	if store.sessions[ids[0]]["id"] != ids[0] || store.events[ids[0]][1]["type"] != "memory.checkpoint" {
		t.Error("selection exposed live rows")
	}
	q.SessionID = ids[1]
	if got := store.selectContinuitySession(q, repos, include); got.Decision != "rejected" || len(got.Candidates) != 0 || got.Session != nil || got.Events != nil {
		t.Fatal("invisible session reached explicit output")
	}
	q.SessionID = ""
	store.sessions[ids[0]]["agent_state"] = map[string]any{"expires_at": time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)}
	if got := store.selectContinuitySession(q, repos, include); got.Decision != "abstain" || len(got.Candidates) != 0 {
		t.Fatal("expired state was selected")
	}
}

func TestFrontierT9BoundCandidates(t *testing.T) {
	s, q, repos := retainedHandoffFixture(512, 1)
	for _, row := range s.agentSessions.sessions {
		row["status"] = "active"
	}
	result := s.frontierT9SelectSession(httptest.NewRequest("POST", "/memory/continuity-zero", nil), q, repos)
	if result.Decision != "abstain" || len(result.Candidates) != 128 || !slices.Contains(result.Reasons, "candidate_list_truncated") || result.Events != nil || result.Session != nil {
		t.Fatalf("ambiguous objectives returned %s, %d references, %v", result.Decision, len(result.Candidates), result.Reasons)
	}
}
