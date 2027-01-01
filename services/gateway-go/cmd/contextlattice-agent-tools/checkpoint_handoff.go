package main

import (
	"errors"
	"net/url"
	"os"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Keep conventional SSH and HTTPS names stable across session start and
// writeback. The default Git remote may carry user info or a query string.
func sessionGitOrigin(worktree string) string {
	raw := gitValueInDir(worktree, "config", "--get", "remote.origin.url")
	if strings.Contains(raw, "://") {
		u, err := url.Parse(raw)
		if err != nil {
			return ""
		}
		u.User, u.RawQuery, u.Fragment, u.RawFragment, u.ForceQuery = nil, "", "", "", false
		return u.String()
	}
	raw, _, _ = strings.Cut(raw, "?")
	raw, _, _ = strings.Cut(raw, "#")
	return raw
}

var checkpointRevision = regexp.MustCompile("^(?:[0-9a-f]{40}|[0-9a-f]{64})$")

// Take the snapshot before writing. Export reads this evidence and never
// updates it to make an old checkpoint appear current.
func checkpointNextAction(parsed parsedArgs, owner map[string]any) (string, string, error) {
	action := parsed.string("next_action", "")
	if parsed.has("next_action") && (action == "" || len(action) > 720 || !utf8.ValidString(action) || strings.IndexFunc(action, unicode.IsControl) >= 0) {
		return "", "", errors.New("--next-action needs one line of up to 720 UTF-8 bytes")
	}
	cwd := firstString(owner["cwd"])
	root := gitValueInDir(cwd, "rev-parse", "--show-toplevel")
	if root == "" {
		// A non-Git session can still have a next action, never a Git claim.
		return action, "", nil
	}
	if firstString(owner["repo"]) == "" {
		owner["repo"] = frontierT9RepositoryBasename(root)
	}
	commit := gitValueInDir(root, "rev-parse", "--verify", "HEAD^{commit}")
	if action == "" {
		// Check a session-level pin even for an ordinary note. Only a
		// requested next step advances the event's revision evidence.
		return "", commit, nil
	}
	if parsed.has("worktree") {
		given, err := os.Stat(firstString(owner["worktree"]))
		actual, rootErr := os.Stat(root)
		if err != nil || rootErr != nil || !os.SameFile(given, actual) {
			return "", "", errors.New("checkpoint worktree does not match --cwd")
		}
	}
	branch := firstString(owner["branch"])
	if branch == "" || (parsed.has("branch") && branch != gitValueInDir(root, "branch", "--show-current")) {
		return "", "", errors.New("checkpoint needs the checked-out branch")
	}
	if parsed.has("repo") {
		origin := frontierT9CLISafeRepositoryIdentity(sessionGitOrigin(root))
		if origin != "" && !strings.EqualFold(origin, frontierT9CLISafeRepositoryIdentity(firstString(owner["repo"]))) {
			return "", "", errors.New("checkpoint repository does not match the Git origin")
		}
	}
	if !checkpointRevision.MatchString(commit) {
		return "", "", errors.New("checkpoint needs a committed revision for --next-action")
	}
	return action, commit, nil
}
