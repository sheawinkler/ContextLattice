package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"github.com/contextlattice/gateway-go/internal/calleridentity"
)

type nativeCaller struct {
	agent, agentID, model, nativeSessionID string
	facts                                  calleridentity.Facts
	explicit                               bool
}

func resolveNativeCaller(parsed parsedArgs, profiles map[string]any) nativeCaller {
	agent := parsed.string("agent", envString("CONTEXTLATTICE_AGENT", ""))
	agentID := parsed.string("agent_id", envString("CONTEXTLATTICE_AGENT_ID", envString("MEMMCP_AGENT_ID", "")))
	explicit := agent != "" || agentID != ""
	if agent == "" && agentID != "" {
		// A unique configured alias may label a known actor, but cannot replace
		// its ID or supply the model currently serving this invocation.
		for name, raw := range profiles {
			if firstString(asMap(raw)["agent_id"]) != agentID {
				continue
			}
			if agent != "" {
				agent = ""
				break
			}
			agent = name
		}
	}
	agent = firstNonEmpty(agent, "agent-cli")
	agentID = firstNonEmpty(agentID, firstString(asMap(profiles[agent])["agent_id"]), agent)
	model := parsed.string("model", envString("CONTEXTLATTICE_MODEL", envString("CONTEXTLATTICE_AGENT_MODEL", "")))
	facts := invocationFacts(parsed, agent, model)
	return nativeCaller{agent: agent, agentID: agentID, model: facts.Model, facts: facts, nativeSessionID: parsed.string("native_session_id", envString("CONTEXTLATTICE_NATIVE_SESSION_ID", "")), explicit: explicit}
}

func (caller nativeCaller) metadata() map[string]any {
	facts := caller.facts
	facts.Model = caller.model
	return facts.Metadata(caller.agentID)
}

func (caller nativeCaller) writeTags(base ...string) []string {
	// Distinguish different callers even when neither reports a model.
	tags := base
	if tag := calleridentity.CallerTag(caller.agentID); tag != "" {
		tags = append(tags, tag)
	}
	if tag := calleridentity.Tag(caller.agentID, caller.model); tag != "" {
		tags = append(tags, tag)
	}
	if name, ok := caller.metadata()["execution_label"].(string); ok {
		tags = append(tags, "execution:"+name)
	}
	return tags
}

func (caller nativeCaller) sessionStatePath(project string) string {
	legacy := sessionStatePath(project)
	if legacy == "" {
		return ""
	}
	encoded, _ := json.Marshal([]string{
		strings.ToLower(project), currentWorkingDir(), caller.agentID, caller.nativeSessionID,
	})
	hash := sha256.Sum256(encoded)
	return filepath.Join(filepath.Dir(legacy), "caller-"+hex.EncodeToString(hash[:16])+".json")
}

func (caller nativeCaller) readSessionState(project string) map[string]any {
	path := caller.sessionStatePath(project)
	state := readSessionStateFile(path)
	if state["agent_id"] == caller.agentID && strings.EqualFold(firstString(state["project"]), project) {
		return state
	}
	// Read only a matching legacy pointer, never the legacy multi-session
	// outcomes. Those could have been left by a different actor in this cwd.
	legacy := readSessionState(project)
	if caller.agentID == "" || caller.nativeSessionID != "" ||
		legacy["agent_id"] != caller.agentID || !strings.EqualFold(firstString(legacy["project"]), project) {
		return map[string]any{}
	}
	delete(legacy, "pending_context_pack_quality_by_session")
	delete(legacy, "latest_context_pack_quality")
	return legacy
}

func (caller nativeCaller) writeSessionState(project, sessionID, objective string, extras map[string]any) {
	path := caller.sessionStatePath(project)
	if sessionID == "" || path == "" {
		return
	}
	state := caller.readSessionState(project)
	state["session_id"] = sessionID
	state["agent_id"] = caller.agentID
	state["project"] = project
	state["source"] = "go-native-cli"
	state["updated_at"] = time.Now().UTC().Format(time.RFC3339)
	if objective != "" {
		state["objective"] = objective
	}
	for key, value := range extras {
		state[key] = value
	}
	_ = writePrivateJSONArtifact(path, state)
}

func (c *cli) checkCallerSession(project, sessionID string, caller nativeCaller, timeout float64) error {
	return c.checkSessionScope(project, sessionID, caller, timeout, nil)
}

func (c *cli) checkSessionScope(project, sessionID string, caller nativeCaller, timeout float64, scope map[string]any) error {
	view := "identity"
	if scope != nil {
		view = "checkpoint"
	}
	raw, _, err := c.requestJSONForValidation(context.Background(), http.MethodGet,
		"/v1/agents/sessions/"+url.PathEscape(sessionID)+"?view="+view, nil, minFloat(timeout, 5))
	row := asMap(raw["session"])
	// The durable actor ID is authoritative; an earlier CLI may have used a
	// different display harness for the same explicit actor.
	if err != nil || raw["ok"] != true ||
		!agentSessionAuthorityMatches(row, sessionID, project, "", caller.agentID) ||
		!liveResumeSession(row, project, caller.agentID) {
		return errors.New("selected session is not active for this caller and project")
	}
	if nativeID := caller.nativeSessionID; nativeID != "" && row["native_session_id"] != nativeID {
		return errors.New("selected session does not match the caller's native session")
	}
	if scope != nil && !checkpointScopeMatches(raw, scope) {
		return errors.New("checkpoint scope differs from the selected session or could not be confirmed. Check the repository, directory, branch and pinned revision before writing")
	}
	return nil
}

func (c *cli) prepareCallerWrite(parsed parsedArgs, project, fileName, content string, requireSessionOwner bool) (map[string]any, nativeCaller, string, error) {
	caller := resolveNativeCaller(parsed, loadAgentProfiles())
	sessionID := parsed.string("session_id", envString("CONTEXTLATTICE_SESSION_ID", ""))
	selected := sessionID != ""
	if !selected {
		sessionID = firstString(caller.readSessionState(project)["session_id"])
	}
	if sessionID != "" && (requireSessionOwner || !selected || caller.explicit || caller.nativeSessionID != "") {
		if err := c.checkCallerSession(project, sessionID, caller, parsed.float("timeout", 10)); err != nil {
			if requireSessionOwner || selected {
				return nil, caller, "", err
			}
			sessionID = ""
		}
	}
	payload := map[string]any{
		"projectName": project,
		"fileName":    fileName,
		"content":     content,
		"session_id":  emptyToNil(sessionID),
		"agent_id":    caller.agentID,
		"tags":        caller.writeTags(),
	}
	if topic := parsed.string("topic_path", ""); topic != "" {
		payload["topicPath"] = topic
	}
	return payload, caller, sessionID, nil
}

func (c *cli) lifecycleCallerSession(parsed parsedArgs, project, objective string, profile adapterProfile) (string, error) {
	return c.lifecycleSessionForWrite(parsed, project, objective, profile, nil)
}

func (c *cli) lifecycleSessionForWrite(parsed parsedArgs, project, objective string, profile adapterProfile, scope map[string]any) (string, error) {
	caller := profile.caller
	selected := parsed.string("session_id", envString("CONTEXTLATTICE_SESSION_ID", ""))
	if selected != "" {
		if scope != nil || caller.explicit || caller.nativeSessionID != "" {
			if err := c.checkSessionScope(project, selected, caller, parsed.float("timeout", 10), scope); err != nil {
				return "", err
			}
		}
		return selected, nil
	}
	if cached := firstString(caller.readSessionState(project)["session_id"]); cached != "" {
		if err := c.checkSessionScope(project, cached, caller, parsed.float("timeout", 10), scope); err != nil {
			return "", err
		}
		return cached, nil
	}
	if scope != nil && autoSessionDisabled() {
		return "", errors.New("automatic session creation is disabled. Start a session explicitly or select one with --session-id")
	}
	ownership := adapterOwnership(parsed)
	ownership["native_session_id"] = caller.nativeSessionID
	id := c.ensureSessionForAgent(project, objective, caller.agent, caller.agentID, ownership, profile, parsed.float("timeout", 30))
	if id == "" && parsed.bool("strict") {
		return "", errors.New("failed to create ContextLattice agent session")
	}
	if scope != nil && id != "" {
		if err := c.checkSessionScope(project, id, caller, parsed.float("timeout", 10), scope); err != nil {
			return "", err
		}
	}
	return id, nil
}

// checkpointWriteScope binds a write to the selected session before saving content.
func checkpointWriteScope(owner map[string]any, commit string) map[string]any {
	values := map[string]any{"commit": commit}
	for k, v := range owner {
		values[k] = v
	}
	return calleridentity.CheckpointScope(values)
}

func checkpointScopeMatches(response, expected map[string]any) bool {
	scope, ok := response["checkpoint_scope"].(map[string]any)
	if !ok {
		// Older gateways return the full, authorized session for an unknown
		// view. Never interpret an empty identity-only response as unbound.
		if _, present := response["checkpoint_scope"]; present {
			return false
		}
		if _, full := response["events"].([]any); !full || len(asMap(response["rollup"])) == 0 {
			return false
		}
		scope = calleridentity.CheckpointScope(asMap(response["session"]))
	}
	if scope["version"] != "checkpoint_scope.v1" {
		return false
	}
	for name, got := range scope {
		if name == "task_id" && expected[name] == nil {
			continue
		}
		if v, valid := got.(string); !valid || v == "" || expected[name] != v {
			return false
		}
	}
	return true
}
