package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAgentSessionCheckpointIdentityView(t *testing.T) {
	s := correctionTestServer(t)
	h := buildMux(s)
	store := s.agentSessions
	store.mu.Lock()
	row := store.sessions[correctionTestSession]
	row["repo"] = "demo/harbor"
	row["branch"] = "other-branch"
	row["cwd"] = "path-to-local-checkpoint"
	row["worktree"] = "private-checkout"
	row["task_id"] = "example-task-private"
	row["objective"] = "owner-only scope"
	row["metadata"] = map[string]any{"commit_sha": strings.Repeat("c", 40)}
	for i := 0; i < 256; i++ {
		store.events[correctionTestSession] = append(store.events[correctionTestSession], map[string]any{"type": "note", "summary": strings.Repeat("background", 128)})
	}
	store.mu.Unlock()
	response := httptest.NewRecorder()
	h.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v1/agents/sessions/"+correctionTestSession+"?view=checkpoint", nil))
	if response.Code != 200 || response.Body.Len() > 1024 || !strings.Contains(response.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("checkpoint check status=%d bytes=%d", response.Code, response.Body.Len())
	}
	for _, item := range []string{"demo/harbor", "other-branch", "path-to-local-checkpoint", "private-checkout", "example-task-private", "owner-only scope", "background", strings.Repeat("c", 40)} {
		if strings.Contains(response.Body.String(), item) {
			t.Fatal("session data appeared in checkpoint response")
		}
	}
	var obj map[string]any
	if json.Unmarshal(response.Body.Bytes(), &obj) != nil || len(obj) != 3 || obj["ok"] != true {
		t.Fatal("invalid checkpoint response")
	}
	scope := anyMap(obj["checkpoint_scope"])
	if len(scope) != 7 || scope["version"] != "checkpoint_scope.v1" || anyMap(obj["session"])["id"] != correctionTestSession {
		t.Fatal("incomplete checkpoint scope")
	}
	for _, field := range []string{"repo", "branch", "cwd", "worktree", "task_id", "commit"} {
		if len(anyToString(scope[field])) != 64 {
			t.Errorf("%s check missing", field)
		}
	}
}
