package main

import (
	"strings"
	"time"
)

// A written calendar day is a different kind of constraint from an instant.
// It has no timezone, and a document's modification time is not evidence that
// its contents describe that day.
func calendarDayLiteral(field string) string {
	v := strings.Trim(field, "\"'()[]{}<>,;.!?:")
	if len(v) != len(time.DateOnly) || v[4] != '-' || v[7] != '-' {
		return ""
	}
	if day, err := time.Parse(time.DateOnly, v); err != nil || day.Year() == 0 {
		return ""
	}
	return v
}

// Only narrow a single-day lookup. Time ranges, negations, comparisons and
// instant queries need the original terms and ordering.
func requestedCalendarDay(query string) string {
	if len(query) > 2048 || strings.Count(query, "-") < 2 {
		return ""
	}
	day := ""
	for _, field := range strings.Fields(query) {
		if currentStateTimestampLiteral(field) != "" {
			return ""
		}
		if d := calendarDayLiteral(field); d != "" {
			if day != "" {
				return ""
			}
			day = d
		}
	}
	if day == "" {
		return ""
	}
	for _, word := range packetWords(strings.ToLower(query)) {
		switch word {
		case "before", "after", "through", "until", "since", "between", "earlier", "later", "around",
			"except", "excluding", "not", "versus", "vs", "by", "prior", "older", "newer", "without",
			"from", "past", "previous", "next", "range", "as":
			return ""
		}
	}
	return day
}

// The general synthesis tokenizer would reduce an ISO date to just its year.
// Keep the day in the eight-term budget for ranking the available excerpts.
func contextPackRankingTerms(query string) []string {
	day := requestedCalendarDay(query)
	if day == "" {
		return synthesisPackQueryTokens(query)
	}
	other := synthesisPackQueryTokens(strings.Replace(query, day, " ", 1))
	return append([]string{day}, other[:min(len(other), 7)]...)
}

type calendarLookup struct {
	day, project string
	terms        map[string]bool
}

func lookupForDay(query, project string) calendarLookup {
	if project == "" {
		return calendarLookup{}
	}
	day := requestedCalendarDay(query)
	if day == "" {
		return calendarLookup{}
	}
	terms := packetObjectiveTerms(query)
	for _, word := range []string{"please", "find", "show", "which", "what", "me", "about", "happened", day, strings.ToLower(project)} {
		delete(terms, word)
	}
	if len(terms) < 2 {
		return calendarLookup{}
	}
	return calendarLookup{day, project, terms}
}

func firstCalendarDay(text string) string {
	for _, field := range strings.Fields(text) {
		if day := calendarDayLiteral(field); day != "" {
			return day
		}
	}
	return ""
}

func (q calendarLookup) matches(project, topic, summary string) bool {
	if q.day == "" || project != q.project || len(summary) > 4096 || len(topic) > 2048 || !strings.Contains(summary, q.day) || firstCalendarDay(summary) != q.day {
		return false
	}
	hit := matchPacketTerms(q.terms, summary+" "+topic)
	return !hit.missingIdentifier && hit.score >= .75 && matchPacketTerms(q.terms, summary).score > 0
}

// Both the raw window and the evidence budget can fill up before a dated
// result is visible. Never trade away warnings, conflicts or verification
// steps to make room for it.
func calendarProtected(kind, status, text string) bool {
	if kind == "risk" || kind == "check" || kind == "conflict" || len(text) > 4096 {
		return true
	}
	lower := strings.ToLower(status + " " + text)
	return contextPackRiskSignal(lower) || contextPackAcceptanceSignal(lower) ||
		containsAny(lower, []string{"do not", "don't", "must not", "never ", "conflict", "disput", "unresolved", "retract", "caution", "warning", "forbidden", "quarantin", "not allowed", "reject", "denied", "prohibit"})
}

func calendarIneligible(status string) bool {
	return containsAny(strings.ToLower(status), []string{"quarantin", "retract", "superseded", "obsolete", "deprecated", "outdated"})
}

// Keep one close-scoring, on-topic match at the boundary. Never fetch
// more rows or infer the day from a file name or database timestamp.
func retainCalendarEvidence(rows []map[string]any, limit int, query, project string) {
	if limit < 2 || len(rows) <= limit || project == "" {
		return
	}
	q := lookupForDay(query, project)
	if q.day == "" {
		return
	}
	// Only consider nearby candidates. Preserve the first result and the
	// relative order of the remaining visible rows, including every warning.
	cutoff := parseScore(rows[limit-1]) * .8
	if cutoff <= 0 {
		return
	}
	for i, row := range rows {
		score, ok := parseFiniteScore(row)
		if !ok || score < cutoff {
			continue
		}
		if !q.matches(anyToString(row["project"]), anyToString(row["topic_path"]), anyToString(row["summary"])) ||
			anyToBool(row["quarantined"]) || !lifecycleSurfacesByDefault(anyToString(row["lifecycle"])) || calendarIneligible(anyToString(row["status"])) {
			continue
		}
		if i < limit {
			return
		}
		for j := limit - 1; j > 0; j-- {
			old := rows[j]
			if anyToString(old["project"]) != q.project || calendarProtected(anyToString(old["kind"]), anyToString(old["status"]), anyToString(old["summary"])) ||
				score < parseScore(old)*.8 {
				continue
			}
			copy(rows[j:limit-1], rows[j+1:limit])
			copy(rows[limit+1:i+1], rows[limit:i])
			rows[limit-1], rows[limit] = row, old
			return
		}
		return
	}
}

// Work only with the trust policy's eligible rows. A date-specific result
// that fits the search window can still miss the twelve cards used by
// synthesis if generic decisions for other days consume the entire budget.
func (q calendarLookup) allocate(items []contextPackEvidenceItem, budget contextPackTokenBudget) ([]contextPackEvidenceItem, []contextPackEvidenceItem, int, string) {
	selected, omitted, used, level := allocateContextPackEvidence(items, budget)
	if q.day == "" {
		return selected, omitted, used, level
	}
	visible := min(len(selected), synthesisPackEvidenceLimit)
	slot := -1
	for i, it := range selected[:visible] {
		if q.matches(it.Project, it.TopicPath, clipText(it.Text, agentPacketEvidenceTextBytes)) {
			return selected, omitted, used, level
		}
		if it.Project != q.project || calendarProtected(it.Kind, it.Status, it.Text) ||
			containsAnyInList(it.WhySelected, "risk_or_contradiction_signal") ||
			containsAnyInList(it.WhySelected, "actionable_verification_signal") ||
			strings.Contains(it.Text, q.day) {
			continue
		}
		if d := firstCalendarDay(it.Text); d != "" {
			slot = i
		}
	}
	if slot < 0 {
		return selected, omitted, used, level
	}
	promote := func(pool []contextPackEvidenceItem, alreadyCounted bool) bool {
		for j, it := range pool {
			if !q.matches(it.Project, it.TopicPath, clipText(it.Text, agentPacketEvidenceTextBytes)) || it.Freshness == "superseded" ||
				calendarIneligible(it.Status) || anyToBool(anyMap(it.TrustAssessment["quarantine"])["quarantined"]) {
				continue
			}
			if !alreadyCounted {
				next := used + it.EstimatedTokens - selected[slot].EstimatedTokens
				if budget.Active && budget.RankedEvidenceTokens > 0 && next > max(96, budget.RankedEvidenceTokens) {
					continue
				}
				used = next
			}
			it.WhySelected = append(append([]any{}, it.WhySelected...), "requested_calendar_day")
			selected[slot], pool[j] = it, selected[slot]
			return true
		}
		return false
	}
	if !promote(selected[visible:], true) {
		promote(omitted, false)
	}
	return selected, omitted, used, level
}
