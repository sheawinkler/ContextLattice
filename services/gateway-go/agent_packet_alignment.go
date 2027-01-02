package main

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// The packet may narrow an upstream recommendation. It must not upgrade a
// weak match merely because a retrieval tokenizer dropped the whole query.
type packetAlignment struct {
	score             float64
	missingIdentifier bool
}

// Keep dotted versions, dates and times together. Treat adjacent words from
// non-space-delimited scripts as runs, so an exact phrase can appear inside
// a sentence without also making "signed" match "unsigned".
func packetWords(text string) []string {
	runes := []rune(text)
	var out []string
	start := -1
	continuous := false
	for i, r := range runes {
		numericSeparator := (r == '.' || r == '-' || r == ':' || r == '/') && i > 0 && i+1 < len(runes) && unicode.IsDigit(runes[i-1]) && unicode.IsDigit(runes[i+1])
		if start >= 0 && unicode.IsMark(r) {
			continue
		}
		word := unicode.IsLetter(r) || unicode.IsNumber(r) || numericSeparator
		run := packetContinuousScript(r)
		if start >= 0 && (!word || continuous != run) {
			out = append(out, string(runes[start:i]))
			start = -1
		}
		if start < 0 && word {
			start = i
			continuous = run
		}
	}
	if start >= 0 {
		out = append(out, string(runes[start:]))
	}
	return out
}

func packetContinuousScript(r rune) bool {
	return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Thai, unicode.Lao, unicode.Khmer)
}

func packetObjectiveTerms(query string) map[string]bool {
	terms := map[string]bool{}
	for _, word := range packetWords(query) {
		lower := strings.ToLower(word)
		if searchIntelligenceStopToken(lower) {
			continue
		}
		switch lower {
		case "a", "an", "as", "at", "be", "by", "can", "did", "do", "has", "i", "in", "is", "of", "on", "to", "was", "who", "why":
			continue
		}
		// Short names such as API, VAT or UI often arrive in lowercase.
		// Keep them alongside exact numbers and longer all-caps identifiers.
		n := utf8.RuneCountInString(word)
		identifier := strings.IndexFunc(word, unicode.IsDigit) >= 0 ||
			(n >= 2 && n <= 3) || (n <= 6 && lower != word && strings.ToUpper(word) == word)
		terms[lower] = terms[lower] || identifier
	}
	return terms
}

func matchPacketTerms(terms map[string]bool, text string) packetAlignment {
	if len(terms) == 0 {
		return packetAlignment{}
	}
	lower := strings.ToLower(text)
	words := map[string]bool{}
	for _, word := range packetWords(lower) {
		words[word] = true
	}
	matched := 0
	missing := false
	for term, identifier := range terms {
		found := words[term]
		if !found {
			r, _ := utf8.DecodeRuneInString(term)
			found = packetContinuousScript(r) && strings.Contains(lower, term)
		}
		if found {
			matched++
		} else if identifier {
			missing = true
		}
	}
	return packetAlignment{score: float64(matched) / float64(len(terms)), missingIdentifier: missing}
}

// Score only visible text and metadata. Keep the existing retrieval score as
// an upper bound. An action involving identifiers requires a single row that
// actually shows them together, including after evidence or text was cut.
func agentPacketEvidenceAlignment(evidence []any, query string) packetAlignment {
	if len(evidence) == 0 {
		return packetAlignment{}
	}
	terms := packetObjectiveTerms(query)
	legacy := synthesisPackQueryTokens(query)
	total := 0.0
	complete := false
	for _, raw := range evidence {
		item := anyMap(raw)
		text := anyToString(item["text"])
		// A proof is aligned by its statement. Scope labels repeat the user's
		// filter and cannot establish missing facts or identifiers.
		if len(anyMap(item["proof"])) == 0 {
			text = strings.Join([]string{text, anyToString(item["file"]), anyToString(item["topic_path"]), anyToString(item["project"])}, " ")
		}
		hit := matchPacketTerms(terms, text)
		complete = complete || !hit.missingIdentifier
		relevance := min(hit.score, lexicalEvidenceAlignment(legacy, text))
		item["relevance"] = roundFloat(relevance, 3)
		total += relevance
	}
	return packetAlignment{score: roundFloat(total/float64(len(evidence)), 3), missingIdentifier: !complete}
}
