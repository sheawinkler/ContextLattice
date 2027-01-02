package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

type notePassage struct {
	File    string `json:"file"`
	SHA256  string `json:"sha256"`
	Start   int    `json:"line_start"`
	End     int    `json:"line_end"`
	Heading string `json:"heading,omitempty"`
	Text    string `json:"text"`
}

type noteEvidence struct {
	notePassage
	Citation string `json:"citation"`
	Hits     int    `json:"matched_terms"`
	bodyHits int
	fileRank int
}

type noteReview struct {
	notesReceipt
	Query     string         `json:"query"`
	TermCount int            `json:"query_terms"`
	Matched   int            `json:"matched_passages"`
	LeftOut   int            `json:"omitted_matches"`
	Result    string         `json:"result"`
	Evidence  []noteEvidence `json:"evidence"`
}

func noteHeading(line string) (string, bool) {
	rest := strings.TrimLeft(line, "#")
	depth := len(line) - len(rest)
	if depth == 0 || depth > 6 || (rest != "" && rest[0] != ' ' && rest[0] != '\t') {
		return "", false
	}
	return strings.TrimSpace(rest), true
}

// Keep the plan bounded even if all 8,192 blocks are excluded. Pointers
// identify where to look in the original without revealing skipped text.
type noteSkip struct {
	Line   int    `json:"line_start"`
	Reason string `json:"reason"`
}

type noteOmissions struct {
	count  int
	sample []noteSkip
}

func (o *noteOmissions) add(line int, reason string) {
	o.count++
	if len(o.sample) < 8 {
		o.sample = append(o.sample, noteSkip{Line: line, Reason: reason})
	}
}

// In product documentation these three literal inline code spans name
// HTTP probes. Check all surrounding text with the usual path and data
// filters. Never relax the checks for a file name or an arbitrary URL.
func noteMarkdownAllowed(text string) bool {
	for _, probe := range []string{"/health", "/healthz", "/readyz"} {
		text = strings.ReplaceAll(text, "`"+probe+"`", "`probe`")
	}
	return noteTextAllowed(text)
}

// A passage is a whole paragraph under the most recent ATX heading. Do not
// splice together text from either side of an omitted block or clip a caveat.
func readNotePassages(name, version, text string, limit int) ([]notePassage, noteOmissions, error) {
	var out []notePassage
	var paragraph []string
	start, lineNo := 0, 0
	var omitted noteOmissions
	heading, fence := "", ""
	frontMatter, comment := false, false
	flush := func() {
		if len(paragraph) == 0 {
			return
		}
		body := strings.TrimSpace(strings.Join(paragraph, "\n"))
		if len(body) > notesPassageBytes {
			omitted.add(start, "long_paragraph")
		} else if !noteMarkdownAllowed(body) {
			omitted.add(start, "withheld")
		} else {
			out = append(out, notePassage{File: name, SHA256: version, Start: start, End: start + len(paragraph) - 1, Heading: heading, Text: body})
		}
		paragraph = nil
	}
	for line := range strings.SplitSeq(text, "\n") {
		lineNo++
		if len(out)+omitted.count > limit {
			return nil, noteOmissions{}, errors.New("review fewer notes at once. The selection exceeds 8192 blocks")
		}
		trimmed := strings.TrimSpace(line)
		switch {
		case lineNo == 1 && trimmed == "---":
			frontMatter = true
			omitted.add(lineNo, "front_matter")
			continue
		case frontMatter:
			if trimmed == "---" || trimmed == "..." {
				frontMatter = false
			}
			continue
		case fence != "":
			if len(trimmed) >= len(fence) && strings.Trim(trimmed, fence[:1]) == "" {
				fence = ""
			}
			continue
		case comment:
			if strings.Contains(trimmed, "-->") {
				comment = false
			}
			continue
		case strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~"):
			flush()
			fence = trimmed[:len(trimmed)-len(strings.TrimLeft(trimmed, trimmed[:1]))]
			omitted.add(lineNo, "fence")
			continue
		case strings.Contains(trimmed, "<!--"):
			flush()
			comment = !strings.Contains(trimmed, "-->")
			omitted.add(lineNo, "comment")
			continue
		case trimmed == "" || trimmed == "---" || trimmed == "***":
			flush()
			continue
		}
		if h, ok := noteHeading(trimmed); ok {
			flush()
			heading = ""
			if len(h) <= 180 && noteMarkdownAllowed(h) {
				heading = h
			} else {
				omitted.add(lineNo, "heading")
			}
			continue
		}
		if len(paragraph) == 0 {
			start = lineNo
		}
		paragraph = append(paragraph, line)
	}
	flush()
	if len(out)+omitted.count > limit {
		return nil, noteOmissions{}, errors.New("review fewer notes at once. The selection exceeds 8192 blocks")
	}
	return out, omitted, nil
}

var noteWikiLink = regexp.MustCompile(`\[\[([^\[\]\n#|]{1,220})(?:[#|][^\[\]\n]*)?\]\]`)

type noteLinks struct {
	byPath map[string]string
	byName map[string]string
}

func noteStem(s string) string {
	if strings.EqualFold(path.Ext(s), ".md") {
		s = strings.TrimSuffix(s, path.Ext(s))
	}
	return strings.ToLower(s)
}

func newNoteLinks(files []string) noteLinks {
	x := noteLinks{byPath: map[string]string{}, byName: map[string]string{}}
	for _, name := range files {
		k := noteStem(name)
		x.byPath[k] = name
		leaf := path.Base(k)
		if _, present := x.byName[leaf]; present {
			x.byName[leaf] = ""
		} else {
			x.byName[leaf] = name
		}
	}
	return x
}

// Resolve wiki names strictly against the selection. Link text never
// becomes an open request. Leave ambiguous basenames unresolved.
func (links noteLinks) selected(source string, blocks []notePassage) []string {
	seen := map[string]bool{}
	for _, b := range blocks {
		for _, m := range noteWikiLink.FindAllStringSubmatch(b.Text, -1) {
			k := noteStem(strings.TrimSpace(m[1]))
			var target string
			if strings.Contains(k, "/") {
				target = links.byPath[k]
			} else {
				target = links.byName[k]
			}
			if target != "" && target != source {
				seen[target] = true
			}
		}
	}
	var names []string
	for name := range seen {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

var noteTimestamp = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}t[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])$`)

// A timestamp is one term. Matching its year, hour and minute in
// unrelated parts of a paragraph is not a timestamp match. A day question
// may also match the calendar date as written with the source offset.
func noteTerms(text string, includeWrittenDay bool) map[string]bool {
	out := make(map[string]bool)
	add := func(s string) {
		s = strings.Trim(s, "._-")
		switch s {
		case "", "a", "an", "the", "is", "are", "was", "were", "what", "when", "why", "how", "where", "who", "did", "do", "does", "to", "in", "for", "of", "on", "at", "and", "or", "our", "about", "we", "can", "it", "please", "which":
			return
		}
		out[s] = true
	}
	for word := range strings.FieldsFuncSeq(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r) && !strings.ContainsRune("._-:+", r)
	}) {
		if !strings.ContainsAny(word, ":+") {
			add(word)
			continue
		}
		stamp := strings.Trim(word, ".:")
		if noteTimestamp.MatchString(stamp) {
			if _, err := time.Parse(time.RFC3339Nano, strings.ToUpper(stamp)); err == nil {
				out[stamp] = true
				if includeWrittenDay {
					out[stamp[:10]] = true
				}
				continue
			}
		}
		for part := range strings.FieldsFuncSeq(word, func(r rune) bool { return r == ':' || r == '+' }) {
			add(part)
		}
	}
	return out
}

// Match whole identifiers. A nearby release or a day in the same month is
// not a substitute for the number requested by the caller.
func scoreNote(p notePassage, terms map[string]bool) (noteEvidence, bool) {
	body, heading := noteTerms(p.Text, true), noteTerms(p.Heading, true)
	count, direct := 0, 0
	for term := range terms {
		if body[term] {
			direct++
			count++
		} else if heading[term] {
			count++
		} else if strings.ContainsFunc(term, unicode.IsNumber) {
			return noteEvidence{}, false
		}
	}
	if count == 0 || count*2 < len(terms) || (direct == 0 && count < len(terms)) {
		return noteEvidence{}, false
	}
	citation := fmt.Sprintf("%s:%d", p.File, p.Start)
	if p.End != p.Start {
		citation += fmt.Sprintf("-%d", p.End)
	}
	return noteEvidence{notePassage: p, Citation: citation, Hits: count, bodyHits: direct}, true
}

// Reserve space for different passages before repeating the same words.
// The strongest match stays first. A heading can change the meaning of a
// paragraph, so compare both fields exactly. Keep every original citation
// eligible and retain only a window of at most eight, even for large files.
func noteReviewWindow(ranked []noteEvidence, limit int) []noteEvidence {
	n := min(limit, len(ranked))
	window := make([]noteEvidence, 0, n)
	repeats := make([]int, 0, n)
	for i, item := range ranked {
		if len(window) == n {
			break
		}
		repeated := false
		for _, prior := range window {
			if prior.Heading == item.Heading && prior.Text == item.Text {
				repeated = true
				break
			}
		}
		if !repeated {
			window = append(window, item)
		} else if len(repeats) < n {
			repeats = append(repeats, i)
		}
	}
	for _, i := range repeats[:n-len(window)] {
		window = append(window, ranked[i])
	}
	return window
}

func selectNoteExcerpts(opts notesOptions, plan notesPlan, passages []notePassage) (noteReview, error) {
	terms := noteTerms(opts.query, false)
	var matches []noteEvidence
	type rankGroup struct {
		file         string
		hits, direct int
	}
	ranks := make(map[rankGroup]int)
	for _, p := range passages {
		if item, ok := scoreNote(p, terms); ok {
			group := rankGroup{item.File, item.Hits, item.bodyHits}
			item.fileRank = ranks[group]
			ranks[group]++
			matches = append(matches, item)
		}
	}
	// At equal relevance, give each source a turn before taking another
	// quote from one file. A long history should not bury a correction.
	// Ties within each round retain sorted path and original line order.
	sort.SliceStable(matches, func(i, j int) bool {
		if matches[i].Hits != matches[j].Hits {
			return matches[i].Hits > matches[j].Hits
		}
		if matches[i].bodyHits != matches[j].bodyHits {
			return matches[i].bodyHits > matches[j].bodyHits
		}
		return matches[i].fileRank < matches[j].fileRank
	})
	out := noteReview{notesReceipt: plan.notesReceipt, Query: opts.query, TermCount: len(terms), Matched: len(matches), Result: "no_match", Evidence: []noteEvidence{}}
	out.Mode = "ask"
	if len(matches) > 0 {
		out.Result = "review"
	}
	// Budget the actual JSON including escaping, indentation and the CLI
	// newline. Keep ranked paragraphs intact, including multiline caveats.
	window := noteReviewWindow(matches, opts.limit)
	for take := len(window); take >= 0; take-- {
		out.Evidence = window[:take]
		out.LeftOut = len(matches) - take
		if len(matches) > 0 && take == 0 {
			out.Result = "budget_too_small"
		}
		var data []byte
		var err error
		if opts.pretty {
			data, err = json.MarshalIndent(out, "", "  ")
		} else {
			data, err = json.Marshal(out)
		}
		if err != nil {
			return out, err
		}
		if len(data)+1 <= opts.maxBytes {
			return out, nil
		}
	}
	return out, errors.New("the question and receipt exceed --max-bytes")
}
