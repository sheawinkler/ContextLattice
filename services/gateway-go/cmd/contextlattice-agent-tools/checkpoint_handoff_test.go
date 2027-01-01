package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestCheckpointHandoffFromNestedGitDirectory(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CONTEXTLATTICE_GLOBAL_HOME", home)
	t.Setenv("CONTEXTLATTICE_REPO_ROOT", home)
	t.Setenv("CONTEXTLATTICE_NATIVE_SESSION_ID", "")
	t.Setenv("CONTEXTLATTICE_ASYNC_INBOX_ACK_PATH", filepath.Join(home, "seen.json"))
	root := frontierT9CLITestGit(t)
	dir := filepath.Join(root, "docs")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := exec.Command("git", "-C", root, "remote", "set-url", "origin", "https://user@example.invalid/demo/alpha.git?view=internal#notes").Run(); err != nil {
		t.Fatal(err)
	}
	head := gitValueInDir(dir, "rev-parse", "HEAD")
	const next = "Confirm the owner approved the revised scope."
	const sid = "sess_checkpoint_example"
	session := map[string]any{"id": sid, "status": "active", "agent_id": "codex_demo", "project": "alpha"}
	starts := make(chan map[string]any, 1)
	writes := make(chan map[string]any, 2)
	events := make(chan map[string]any, 2)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		response := map[string]any{"ok": true}
		var body map[string]any
		if r.Method == http.MethodPost {
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
		}
		switch r.URL.Path {
		case "/v1/agents/sessions/start":
			response["session"] = session
			starts <- body
		case "/v1/agents/sessions/" + sid:
			response["session"] = session
			if r.URL.Query().Get("view") == "checkpoint" {
				response["checkpoint_scope"] = checkpointWriteScope(map[string]any{"branch": "main"}, head)
			}
		case "/memory/write":
			response["id"] = "write-compact"
			writes <- body
		case "/v1/agents/sessions/event":
			response["event"] = map[string]any{"id": "evt-compact", "type": body["type"], "status": "active", "created_at": "2026-07-12T00:00:00Z"}
			events <- body
		case "/v1/agents/sessions/" + sid + "/rollup":
			response["rollup"] = map[string]any{"agent_inbox": map[string]any{"items": []any{}}}
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(response)
	}))
	defer gateway.Close()
	run := func(args ...string) string {
		t.Helper()
		var buf bytes.Buffer
		c := newCLI(&buf, io.Discard)
		c.baseURL = gateway.URL
		cmd := append([]string{"contextlattice"}, args...)
		cmd = append(cmd, "--project", "alpha", "--agent", "codex", "--agent-id", "codex_demo", "--session-id", sid, "--cwd", dir)
		if err := c.run(cmd); err != nil {
			t.Fatalf("%s failed: %v", args[0], err)
		}
		return buf.String()
	}
	run("session", "start", "Review the change in scope.")
	receipt := run("remember", "The scope changed.", "--next-action", next)
	if strings.Contains(receipt, next) || strings.Contains(receipt, root) || strings.Contains(receipt, head) {
		t.Fatal("unexpected checkpoint detail in compact receipt")
	}
	if len(starts) != 1 || len(writes) != 1 || len(events) != 1 {
		t.Fatal("expected a session, memory write and one event")
	}
	event := <-events
	m := asMap(event["metadata"])
	if event["type"] != "writeback.completed" || m["commit"] != head || m["next_action"] != next || head == "" {
		t.Fatal("missing scoped evidence on checkpoint event")
	}
	for _, o := range []map[string]any{<-starts, <-writes, asMap(m["agent_state"]), asMap(m["ownership"])} {
		if o["repo"] != "https://example.invalid/demo/alpha.git" || o["worktree"] != gitValueInDir(dir, "rev-parse", "--show-toplevel") || o["branch"] != "main" {
			t.Fatal("Git identity changed between start and checkpoint")
		}
	}
	run("remember", "No new instruction.")
	if len(events) != 1 || len(writes) != 1 {
		t.Fatal("ordinary checkpoint failed")
	}
	ordinary := asMap((<-events)["metadata"])
	if ordinary["commit"] != nil || ordinary["next_action"] != nil {
		t.Fatal("unrequested action or revision")
	}
}

func TestCheckpointHandoffInvalidInputBeforeSession(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CONTEXTLATTICE_GLOBAL_HOME", home)
	root := frontierT9CLITestGit(t)
	empty := t.TempDir()
	if err := exec.Command("git", "-C", empty, "init", "-b", "main").Run(); err != nil {
		t.Fatal(err)
	}
	var requests atomic.Int64
	g := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		http.Error(w, "unexpected", http.StatusConflict)
	}))
	defer g.Close()
	for _, args := range [][]string{
		{"--branch", "other"}, {"--repo", "different/ContextLattice"}, {"--worktree", home},
		{"--cwd", empty}, {"--next-action", " "}, {"--next-action", strings.Repeat("é", 361)},
		{"--next-action", "action\nother"}, {"--next-action", string([]byte{0xff})},
	} {
		c := newCLI(io.Discard, io.Discard)
		c.baseURL = g.URL
		cmd := []string{"contextlattice", "remember", "state", "--cwd", root, "--next-action", "Check approval."}
		if err := c.run(append(cmd, args...)); err == nil {
			t.Errorf("unexpected success with %s", args[0])
		}
	}
	if requests.Load() != 0 {
		t.Fatalf("invalid handoff made %d requests", requests.Load())
	}
}

func TestCheckpointHandoffLocalScope(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	root := frontierT9CLITestGit(t)
	if err := exec.Command("git", "-C", root, "remote", "remove", "origin").Run(); err != nil {
		t.Fatal(err)
	}
	parsed := parsedArgs{values: map[string]string{"cwd": root, "next_action": strings.Repeat("é", 360)}}
	o := adapterOwnership(parsed)
	next, id, err := checkpointNextAction(parsed, o)
	if err != nil || len(next) != 720 || id != gitValueInDir(root, "rev-parse", "HEAD") || o["repo"] != filepath.Base(root) {
		t.Fatalf("local scope failed: %v", err)
	}
	if err := exec.Command("git", "-C", root, "checkout", "--detach", "--quiet").Run(); err != nil {
		t.Fatal(err)
	}
	if _, _, err := checkpointNextAction(parsed, adapterOwnership(parsed)); err == nil {
		t.Fatal("detached revision was assigned a branch")
	}
	parsed.values["cwd"] = t.TempDir()
	next, id, err = checkpointNextAction(parsed, adapterOwnership(parsed))
	if err != nil || next == "" || id != "" {
		t.Fatal("non-Git action must have no revision")
	}
}

func TestCheckpointHandoffRejectsUnconfirmedOwnership(t *testing.T) {
	const branch = "release"
	pin := strings.Repeat("f", 40)
	want := checkpointWriteScope(map[string]any{"branch": "release", "cwd": "project/checkout", "repo": "demo/alpha"}, pin)
	old := func(row map[string]any) map[string]any {
		return map[string]any{"session": row, "rollup": map[string]any{"status": "active"}, "events": []any{}}
	}
	if !checkpointScopeMatches(old(map[string]any{"branch": branch, "metadata": map[string]any{"commit": pin}}), want) {
		t.Fatal("legacy session check failed")
	}
	for i, row := range []map[string]any{
		{"session": map[string]any{"id": "only-identity"}},
		{"checkpoint_scope": nil},
		{"checkpoint_scope": map[string]any{}},
		{"checkpoint_scope": map[string]any{"version": "checkpoint_scope.v2"}},
		{"checkpoint_scope": checkpointWriteScope(map[string]any{"branch": "other"}, pin)},
		{"checkpoint_scope": checkpointWriteScope(map[string]any{"branch": branch}, strings.Repeat("d", 40))},
		old(map[string]any{"cwd": "other/checkout"}),
		old(map[string]any{"repo": "other/alpha"}),
		old(map[string]any{"agent_state": map[string]any{"head_sha": strings.Repeat("0", 40)}}),
	} {
		if checkpointScopeMatches(row, want) {
			t.Errorf("unexpected agreement at index %d", i)
		}
	}
}

func TestCheckpointHandoffBranchChangeDoesNotWrite(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CONTEXTLATTICE_GLOBAL_HOME", home)
	t.Setenv("CONTEXTLATTICE_NATIVE_SESSION_ID", "")
	root := frontierT9CLITestGit(t)
	var reads, writes atomic.Int64
	g := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Query().Get("view") != "checkpoint" {
			writes.Add(1)
			http.Error(w, "unexpected mutation", http.StatusConflict)
			return
		}
		reads.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "session": map[string]any{"project": "alpha", "id": "sess_active", "agent_id": "codex_demo", "status": "active"}, "checkpoint_scope": checkpointWriteScope(map[string]any{"branch": "different"}, "")})
	}))
	defer g.Close()
	c := newCLI(io.Discard, io.Discard)
	c.baseURL = g.URL
	for _, extra := range [][]string{nil, {"--next-action", "Ask the owner."}} {
		args := []string{"contextlattice", "remember", "example", "--project", "alpha", "--agent", "codex", "--agent-id", "codex_demo", "--session-id", "sess_active", "--cwd", root}
		if err := c.run(append(args, extra...)); err == nil || !strings.Contains(err.Error(), "checkpoint scope") {
			t.Fatalf("expected a scope conflict, got %v", err)
		}
	}
	if reads.Load() != 2 || writes.Load() != 0 {
		t.Fatalf("reads=%d mutations=%d", reads.Load(), writes.Load())
	}
}

func testCheckpointIdentity(id, actor string) map[string]any {
	return map[string]any{"ok": true, "session": map[string]any{"id": id, "project": "alpha", "status": "active", "agent_id": actor}, "checkpoint_scope": map[string]any{"version": "checkpoint_scope.v1"}}
}

func TestCheckpointHandoffNativeDefaultsAndDisabledAutoSession(t *testing.T) {
	useDefaultLifecycleCaller(t)
	t.Setenv("CONTEXTLATTICE_AUTO_SESSION_DISABLED", "1")
	t.Setenv("CONTEXTLATTICE_PROJECT", "harbor")
	root := frontierT9CLITestGit(t)
	inputs := make(chan map[string]any, 2)
	g := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/agents/sessions/start" {
			t.Error("unexpected request")
			http.Error(w, "unexpected", http.StatusConflict)
			return
		}
		var row map[string]any
		_ = json.NewDecoder(r.Body).Decode(&row)
		inputs <- row
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))
	defer g.Close()
	c := newCLI(io.Discard, io.Discard)
	c.baseURL = g.URL
	if err := c.run([]string{"contextlattice", "remember", "Unassigned note.", "--cwd", root, "--next-action", "Confirm delivery."}); err == nil || !strings.Contains(err.Error(), "disabled") || len(inputs) != 0 {
		t.Fatalf("unexpected auto-session: %v", err)
	}
	for _, args := range [][]string{nil, {"--agent", "codex"}} {
		cmd := []string{"contextlattice", "session", "start", "Review delivery.", "--cwd", root}
		if err := c.run(append(cmd, args...)); err != nil {
			t.Fatal(err)
		}
		caller := resolveNativeCaller(parseArgs(args, commonStringFlags(), commonBoolFlags()), loadAgentProfiles())
		if len(inputs) != 1 {
			t.Fatal("expected one explicit start")
		}
		row := <-inputs
		if row["project"] != "harbor" || row["agent"] != caller.agent || row["agent_id"] != caller.agentID {
			t.Fatal("start and remember used different defaults")
		}
	}
}
