package main

import "strings"

// Search and full synthesis can deliberately supplement scarce results from
// a parent topic. An explicitly scoped packet has no such research context.
// Check structured sources before ranking, clipping identities or rendering.
type agentPacketTopic struct {
	project string
	path    string
	invalid bool
}

func requestedPacketTopic(request map[string]any, project, topic string) agentPacketTopic {
	raw := strings.TrimSpace(anyToString(request["topic_path"]))
	if raw == "" {
		return agentPacketTopic{}
	}
	wanted, valid := normalizeBrowserTopicPath(raw)
	returned, ok := normalizeBrowserTopicPath(topic)
	requestedProject := strings.TrimSpace(anyToString(request["project"]))
	return agentPacketTopic{
		project: project, path: wanted,
		invalid: !valid || !ok || wanted == "" || wanted != returned || len(topic) > 240 || len(project) > 120 ||
			(requestedProject != "" && !strings.EqualFold(requestedProject, project)),
	}
}

func (scope agentPacketTopic) active() bool { return scope.invalid || scope.path != "" }

func (scope agentPacketTopic) matches(row map[string]any) bool {
	raw, ok := row["topic_path"].(string)
	if scope.invalid || !ok || len(raw) > 240 {
		return false
	}
	project, _ := row["project"].(string)
	if scope.project != "" && !strings.EqualFold(strings.TrimSpace(project), scope.project) {
		return false
	}
	path, valid := normalizeBrowserTopicPath(raw)
	return valid && (path == scope.path || strings.HasPrefix(path, scope.path+"/"))
}

func (scope agentPacketTopic) selectRows(rows []any) ([]any, int) {
	if !scope.active() {
		return rows, 0
	}
	out := make([]any, 0, len(rows))
	for _, raw := range rows {
		if scope.matches(anyMap(raw)) {
			out = append(out, raw)
		}
	}
	return out, len(rows) - len(out)
}

// The first support is the source finding. synthesisClaims scopes the
// temporal ledger independently. Keep those disputes intact. Check every
// additional file reference, including ones beyond the compact display cap.
func (scope agentPacketTopic) acceptsClaim(claim map[string]any) bool {
	support := contextPackAnyList(claim["support"])
	if len(support) == 0 || !scope.matches(anyMap(support[0])) {
		return false
	}
	for _, refs := range [][]any{support[1:], contextPackAnyList(claim["opposition"])} {
		for _, raw := range refs {
			ref := anyMap(raw)
			if ref["kind"] == "temporal_claim" && ref["topic_path"] == nil && ref["project"] == nil && ref["file"] == nil {
				continue
			}
			if !scope.matches(ref) {
				return false
			}
		}
	}
	return true
}

func constrainPacketTopic(gate map[string]any, exclusions int) {
	if exclusions == 0 {
		return
	}
	if gate["decision"] == "act" {
		gate["decision"] = "verify"
	}
	const why = "Some evidence was outside the selected topic or lacked a matching source. Review the full research before acting."
	reasons := contextPackAnyList(gate["reasons"])
	gate["reasons"] = append([]any{why}, reasons[:minInt(len(reasons), 3)]...)
}
