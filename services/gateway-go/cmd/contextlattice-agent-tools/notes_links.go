package main

import (
	"io/fs"
	"net/url"
	"path"
	"sort"
	"strings"
)

// One record per ordered pair, even if two notes mention each other
// thousands of times. Never put the label or unselected path in a plan.
type noteLinkSite struct {
	Target   string `json:"target"`
	Line     int    `json:"line"`
	Mentions int    `json:"mentions"`
}

func noteStem(s string) string {
	return strings.TrimSuffix(strings.ToLower(s), ".md")
}

// Inputs are approved paragraphs. Match whole, single-line wiki references
// and simple relative Markdown destinations. Ignore inline examples (a code
// span can cross lines), escaped brackets, image URLs and unsupported syntax.
// An unclosed code span conservatively hides the rest of this paragraph.
func visitNoteReferences(p notePassage, emit func(name string, line int, relative bool)) {
	line, ticks := p.Start, 0
	for text := range strings.SplitSeq(p.Text, "\n") {
		for i := 0; i < len(text); {
			if text[i] == '`' {
				j := i + 1
				for j < len(text) && text[j] == '`' {
					j++
				}
				if ticks == 0 {
					ticks = j - i
				} else if ticks == j-i {
					ticks = 0
				}
				i = j
				continue
			}
			if ticks != 0 {
				i++
				continue
			}
			if text[i] == '\\' {
				i += 2
				continue
			}
			if text[i] != '[' {
				i++
				continue
			}
			wiki := strings.HasPrefix(text[i:], "[[")
			start := i + 1
			if wiki {
				start++
			}
			n := strings.IndexAny(text[start:], "[]`")
			if n < 0 {
				break
			}
			end := start + n
			if wiki && strings.HasPrefix(text[end:], "]]") {
				dest, _, _ := strings.Cut(text[start:end], "|")
				name, _, _ := strings.Cut(dest, "#")
				name = strings.TrimSpace(name)
				if name != "" && len(name) <= 220 && !strings.ContainsAny(name, ":\\") && fs.ValidPath(name) {
					emit(name, line, false)
				}
				i = end + 2
				continue
			}
			if wiki || !strings.HasPrefix(text[end:], "](") {
				i = end
				continue
			}
			target := text[end+2:]
			endURL := strings.IndexAny(target, "()[]`")
			if endURL < 0 {
				break
			}
			image := i > 0 && text[i-1] == '!'
			i = end + 2 + endURL
			if target[endURL] != ')' {
				continue
			}
			i++
			if image {
				continue
			}
			raw, _, _ := strings.Cut(target[:endURL], "#")
			name, err := url.PathUnescape(raw)
			if err != nil || len(name) > 220 || !strings.EqualFold(path.Ext(name), ".md") ||
				!fs.ValidPath(name) || strings.ContainsAny(name, ":\\?\n\r\t") {
				continue
			}
			emit(name, line, true)
		}
		line++
	}
}

// Resolve against selected names only. "notes ask" and "notes verify" never
// need to build this index. References do not affect ranking or evidence.
func (plan *notesPlan) indexLinks(passages []notePassage) {
	byPath := make(map[string]*noteSource)
	byName := make(map[string]*noteSource)
	for i := range plan.Sources {
		s := &plan.Sources[i]
		key := noteStem(s.File)
		byPath[key] = s
		leaf := path.Base(key)
		if _, exists := byName[leaf]; exists {
			byName[leaf] = nil // ambiguous, even if one candidate is the source
		} else {
			byName[leaf] = s
		}
	}

	type pair struct{ from, to *noteSource }
	sites := make(map[pair]int)
	for _, p := range passages {
		source := byPath[noteStem(p.File)]
		visitNoteReferences(p, func(name string, line int, relative bool) {
			key := noteStem(name)
			lookup := byName
			if relative {
				key = noteStem(path.Join(path.Dir(p.File), name))
				lookup = byPath
			} else if strings.Contains(key, "/") {
				lookup = byPath
			}
			target, known := lookup[key]
			switch {
			case !known:
				source.UnresolvedLinks++
			case target == nil:
				source.AmbiguousLinks++
			case target != source:
				key := pair{source, target}
				if j, exists := sites[key]; exists {
					source.LinkSites[j].Mentions++
					return
				}
				sites[key] = len(source.LinkSites)
				source.LinkSites = append(source.LinkSites, noteLinkSite{Target: target.File, Line: line, Mentions: 1})
				source.Links = append(source.Links, target.File)
				target.Backlinks = append(target.Backlinks, source.File)
			}
		})
	}
	for _, s := range plan.Sources {
		sort.Strings(s.Links)
		sort.Strings(s.Backlinks)
	}
}
