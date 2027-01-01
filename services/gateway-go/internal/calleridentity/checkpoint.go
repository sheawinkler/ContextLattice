// Package calleridentity contains the local and gateway caller conventions.
package calleridentity

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
)

var revision = regexp.MustCompile("^[0-9a-f]{7,64}$")

// CheckpointScope compares the retained ownership with a requested write
// without returning paths or the session history. These are consistency
// checks. Authorization still comes from the ordinary session read.
func CheckpointScope(row map[string]any) map[string]any {
	result := map[string]any{"version": "checkpoint_scope.v1"}
	add := func(k, v string) {
		sum := sha256.Sum256([]byte("checkpoint_scope.v1\n" + k + "\n" + v))
		result[k] = hex.EncodeToString(sum[:])
	}
	state, _ := row["agent_state"].(map[string]any)
	for _, k := range []string{"repo", "branch", "worktree", "cwd", "task_id"} {
		for _, part := range []map[string]any{row, state} {
			v, _ := part[k].(string)
			if v = strings.TrimSpace(v); v != "" {
				add(k, v)
				break
			}
		}
	}
	// Only an explicit session-level pin is immutable across checkpoints.
	// The last writeback event is allowed to advance with the next commit.
	meta, _ := row["metadata"].(map[string]any)
	for _, part := range []map[string]any{row, meta, state} {
		for _, key := range []string{"commit", "commit_sha", "head_sha"} {
			value, _ := part[key].(string)
			value = strings.ToLower(strings.TrimSpace(value))
			if revision.MatchString(value) {
				add("commit", value)
				return result
			}
		}
	}
	return result
}
