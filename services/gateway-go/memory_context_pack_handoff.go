package main

import "strings"

// Generated handoffs contain both the active task and an echo of earlier
// retrieval. Only the former is evidence about what happened in the session.
// Leave ordinary notes, raw search results and explicit record lookups alone.
func contextPackHandoffText(query string, row map[string]any, text string) (string, bool) {
	if !strings.HasPrefix(text, "# Context Compaction Handoff") ||
		!strings.HasPrefix(anyToString(row["file"]), "notes/compaction/") {
		return text, false
	}
	body := strings.ReplaceAll(clipText(text, 32*1024), "\r\n", "\n")
	header, _, _ := strings.Cut(body, "\n## ")
	if !strings.HasPrefix(header, "# Context Compaction Handoff\n\n- generated_at: ") ||
		!strings.Contains(header, "\n- agent_id: ") ||
		!strings.Contains(header, "\n- topic_path: runbooks/context-compaction-handoff\n") {
		return text, false
	}
	lower := strings.ToLower(strings.TrimSpace(query))
	if lower == "" || containsAny(lower, []string{
		"generated_at", "generated at", "timestamp", "session id", "session_id", "agent id", "agent_id",
		"cwd", "working directory", "branch", "topic_path", "retrieval_mode", "metadata", "notes/compaction/",
		"list handoffs", "list compaction", "list context compaction", "changed_files", "commands_run",
	}) {
		return text, false
	}
	file := anyToString(row["file"])
	for _, word := range strings.Fields(query) {
		literal := len(word) >= 8 && strings.ContainsAny(word, "/-") && (strings.Contains(header, word) || strings.Contains(file, word))
		if literal || currentStateTimestampLiteral(word) != "" {
			return text, false
		}
	}
	// Do not treat either the producer's fallback or an index-clipped
	// prefix of it as a task. A real continuation after the prefix counts.
	placeholder := func(value string) bool {
		for _, fallback := range []string{"continue objective-aligned execution after context compaction", "_no explicit summary provided_"} {
			if value == fallback || (strings.HasSuffix(value, "...") && strings.HasPrefix(fallback, strings.TrimSuffix(value, "..."))) {
				return true
			}
		}
		return false
	}
	var summary, objective, blockers, next string
	for _, section := range strings.Split(body, "\n## ")[1:] {
		heading, value, _ := strings.Cut(section, "\n")
		value = strings.TrimSpace(value)
		switch heading {
		case "Active Objective Summary":
			if !placeholder(value) {
				summary = value
			}
		case "Session State":
			for _, line := range strings.Split(value, "\n") {
				field, content, ok := strings.Cut(strings.TrimPrefix(line, "- "), ": ")
				if !ok || strings.TrimSpace(content) == "" || placeholder(content) {
					continue
				}
				switch field {
				case "blockers":
					blockers = line
				case "objective":
					objective = line
				case "next_action":
					next = line
				}
			}
		default:
			// Mission, retrieved facts, warnings and the generic resume
			// contract belong to the envelope, even if a fact embeds headings.
			return handoffExcerpt(blockers, summary, objective, next), true
		}
	}
	return handoffExcerpt(blockers, summary, objective, next), true
}

func handoffExcerpt(fields ...string) string {
	lines := fields[:0]
	for _, field := range fields {
		if field != "" {
			lines = append(lines, field)
		}
	}
	return clipText(strings.Join(lines, "\n"), 360)
}

// Take substantive rows first, retaining the original order within each
// group. Keep raw and presentation rows paired for verified-file attribution.
// The complete server snapshot stays in retrieval order.
func contextPackPresentationRows(query string, raw, captured []map[string]any, limit int) ([]map[string]any, []map[string]any) {
	n := minInt(limit, len(captured))
	selected := make([]map[string]any, 0, n)
	sources := make([]map[string]any, 0, n)
	deferred := make([]int, 0, n)
	for i, row := range captured {
		if len(selected) == n {
			break
		}
		text := anyToString(row["summary"])
		if !anyToBool(row["quarantined"]) && strings.HasPrefix(text, "# Context Compaction Handoff") {
			text, _, _ = contextPackEvidenceSource(raw[i])
		}
		if focused, generated := contextPackHandoffText(query, row, text); generated && focused == "" {
			if len(deferred) < n {
				deferred = append(deferred, i)
			}
			continue
		}
		selected = append(selected, row)
		sources = append(sources, raw[i])
	}
	for _, i := range deferred[:minInt(len(deferred), n-len(selected))] {
		selected = append(selected, captured[i])
		sources = append(sources, raw[i])
	}
	return sources, selected
}
