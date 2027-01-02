package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const notesUsage = `contextlattice notes plan --project NAME --file Notes.md [--file other/Decision.md ...]
contextlattice notes ask --project NAME --file Notes.md --query "What changed?" [--snapshot SHA256] [--limit 6] [--max-bytes 12288]
contextlattice notes verify --review Saved.json --project NAME --file Notes.md --query "What changed?"

Select up to 32 local Markdown files below the current directory. Repeat --file for each one.
Plan reports file revisions, sizes, omissions, links and backlinks with first mention lines. No excerpts.
Ask returns direct excerpts with source lines for review. Pin a plan with --snapshot to reject changes.
Different passages come before repeats with identical headings and text. Counts include every match.
Verify repeats your question on the whole selection. Supply the project and question you expected.
It checks the snapshot, returned excerpts and omission counts. It cannot confirm authorship.
A missing result covers only the passages searched. Check skipped blocks with notes plan.
Only select notes suitable for your terminal or agent. No network, indexing or automatic link following.`

const (
	notesFileLimit    = 32
	notesFileBytes    = 256 << 10
	notesTotalBytes   = 2 << 20
	notesPassageLimit = 8192
	notesPassageBytes = 2048
)

type notesOptions struct {
	pretty                           bool
	project, query, snapshot, review string
	files                            []string
	limit, maxBytes                  int
}

func parseNotesOptions(mode string, args []string) (notesOptions, error) {
	var opts notesOptions
	verify := mode == "verify"
	querying := mode == "ask" || verify
	if verify {
		for _, name := range []string{"project", "query", "review"} {
			if err := rejectDuplicateCLIFlag(args, name); err != nil {
				return opts, err
			}
		}
	}
	f := flag.NewFlagSet("notes", flag.ContinueOnError)
	f.SetOutput(io.Discard)
	f.StringVar(&opts.project, "project", "", "")
	f.BoolVar(&opts.pretty, "pretty", false, "")
	f.Func("file", "", func(value string) error {
		if len(opts.files) >= notesFileLimit {
			return errors.New("too many notes")
		}
		opts.files = append(opts.files, filepath.ToSlash(value))
		return nil
	})
	if querying {
		f.StringVar(&opts.query, "query", "", "")
	}
	if verify {
		f.StringVar(&opts.review, "review", "", "")
	} else if mode == "ask" {
		f.StringVar(&opts.snapshot, "snapshot", "", "")
		f.IntVar(&opts.limit, "limit", 6, "")
		f.IntVar(&opts.maxBytes, "max-bytes", 12288, "")
	}
	// A parsing error can include user text. Report the expected arguments instead.
	if err := f.Parse(args); err != nil || f.NArg() != 0 {
		return opts, errors.New("invalid options. See contextlattice notes --help")
	}
	if !safeNotesProject(opts.project) || len(opts.files) == 0 {
		return opts, errors.New("provide --project and one to 32 explicit --file paths")
	}
	seen := make(map[string]bool)
	sort.Strings(opts.files)
	for _, name := range opts.files {
		fold := strings.ToLower(name)
		if !validNotePath(name, ".md") || seen[fold] {
			return opts, errors.New("use distinct, visible .md files with paths relative to this directory")
		}
		seen[fold] = true
	}
	if querying {
		opts.query = strings.TrimSpace(opts.query)
		if len(opts.query) > 512 || strings.ContainsAny(opts.query, "\r\n\t") || !noteTextAllowed(opts.query) || len(noteTerms(opts.query, false)) == 0 {
			return opts, errors.New("provide a short, non-sensitive --query naming the decision or topic")
		}
	}
	if verify {
		opts.review = filepath.ToSlash(opts.review)
		if !validNotePath(opts.review, ".json") {
			return opts, errors.New("provide --review with a visible .json file relative to this directory")
		}
	}
	if mode == "ask" {
		if opts.limit < 1 || opts.limit > 8 || opts.maxBytes < 2048 || opts.maxBytes > 32768 {
			return opts, errors.New("choose --limit from 1 to 8 and --max-bytes from 2048 to 32768")
		}
		if cliArgPresent(args, "snapshot") {
			digest, err := hex.DecodeString(opts.snapshot)
			if err != nil || len(digest) != sha256.Size {
				return opts, errors.New("use the snapshot_sha256 from the plan as --snapshot")
			}
		}
	}
	return opts, nil
}

func safeNotesProject(name string) bool {
	if len(name) == 0 || len(name) > 80 || !noteTextAllowed(name) {
		return false
	}
	for i, r := range name {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) && (i == 0 || !strings.ContainsRune("_.-", r)) {
			return false
		}
	}
	return true
}

func noteTextAllowed(text string) bool {
	if strings.ContainsFunc(text, func(r rune) bool {
		return unicode.Is(unicode.Bidi_Control, r) || (unicode.IsControl(r) && r != '\n' && r != '\t')
	}) {
		return false
	}
	clean, ok := adapterPublicString(text)
	return ok && clean == text
}

func validNotePath(name, extension string) bool {
	if len(name) > 220 || !fs.ValidPath(name) || !filepath.IsLocal(name) || strings.ContainsAny(name, ":\\\r\n\t") || !strings.EqualFold(path.Ext(name), extension) || !noteTextAllowed(name) {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if strings.HasPrefix(part, ".") || strings.TrimSpace(part) != part || strings.ContainsFunc(part, unicode.IsControl) {
			return false
		}
	}
	return true
}

// A source selection lasts for this invocation. Never expand a directory,
// discover siblings, resolve links in the document or modify a file grant.
func openSelectedNote(root *os.Root, name string, remaining int) ([]byte, error) {
	const invalid = "select an unchanged regular UTF-8 file without symlinks"
	var info os.FileInfo
	var err error
	prefix := ""
	for part := range strings.SplitSeq(name, "/") {
		prefix = path.Join(prefix, part)
		info, err = root.Lstat(filepath.FromSlash(prefix))
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return nil, errors.New(invalid)
		}
	}
	if info == nil || !info.Mode().IsRegular() {
		return nil, errors.New(invalid)
	}
	if info.Size() > int64(min(notesFileBytes, remaining)) {
		return nil, errors.New("file exceeds the 256 KiB file or 2 MiB selection limit")
	}
	file, err := root.Open(filepath.FromSlash(name))
	if err != nil {
		return nil, errors.New(invalid)
	}
	defer file.Close()
	consistent := func(other os.FileInfo, err error) bool {
		return err == nil && other.Mode().IsRegular() && os.SameFile(other, info) && other.Size() == info.Size() && other.ModTime().Equal(info.ModTime())
	}
	if !consistent(file.Stat()) {
		return nil, errors.New(invalid)
	}
	data, err := io.ReadAll(io.LimitReader(file, info.Size()+1))
	if err != nil || int64(len(data)) != info.Size() || !consistent(file.Stat()) || !consistent(root.Lstat(filepath.FromSlash(name))) ||
		!utf8.Valid(data) || strings.ContainsRune(string(data), 0) {
		return nil, errors.New(invalid)
	}
	return data, nil
}

type noteSource struct {
	File            string         `json:"file"`
	SHA256          string         `json:"sha256"`
	Bytes           int            `json:"bytes"`
	Passages        int            `json:"passages"`
	Links           []string       `json:"links,omitempty"`
	Backlinks       []string       `json:"backlinks,omitempty"`
	LinkSites       []noteLinkSite `json:"link_sites,omitempty"`
	UnresolvedLinks int            `json:"unresolved_links,omitempty"`
	AmbiguousLinks  int            `json:"ambiguous_links,omitempty"`
	Omitted         int            `json:"omitted_passages"`
	Skipped         []noteSkip     `json:"skipped_sample,omitempty"`
}

type notesReceipt struct {
	Schema      string `json:"schema_id"`
	Mode        string `json:"mode"`
	Project     string `json:"project"`
	Observed    string `json:"observed_at"`
	Selection   string `json:"selection_sha256"`
	Snapshot    string `json:"snapshot_sha256"`
	SourceCount int    `json:"source_count"`
	ReadBytes   int    `json:"bytes_read"`
	Passages    int    `json:"passages"`
	Omitted     int    `json:"omitted_passages"`
}

type notesPlan struct {
	notesReceipt
	Sources []noteSource `json:"sources"`
}

func digestNoteValue(value any) string {
	// Callers pass ordered slices of strings, never maps or local root paths.
	data, _ := json.Marshal(value)
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

func prepareNotes(opts notesOptions) (notesPlan, []notePassage, error) {
	var plan notesPlan
	root, err := os.OpenRoot(".")
	if err != nil {
		return plan, nil, errors.New("cannot open the current notes directory")
	}
	defer root.Close()
	plan.Schema = "contextlattice.notes.v1"
	plan.Mode = "plan"
	plan.Project = opts.project
	plan.SourceCount = len(opts.files)
	plan.Selection = digestNoteValue(append([]string{plan.Schema, opts.project}, opts.files...))
	versions := []string{plan.Selection}
	var passages []notePassage
	for i, name := range opts.files {
		data, err := openSelectedNote(root, name, notesTotalBytes-plan.ReadBytes)
		if err != nil {
			return plan, nil, fmt.Errorf("note %d in sorted selection: %w", i+1, err)
		}
		version := fmt.Sprintf("%x", sha256.Sum256(data))
		versions = append(versions, version)
		plan.ReadBytes += len(data)
		text := strings.TrimPrefix(string(data), "\uFEFF")
		text = strings.ReplaceAll(text, "\r\n", "\n")
		if strings.ContainsRune(text, '\r') {
			return plan, nil, errors.New("convert Markdown line endings to LF or CRLF")
		}
		chunks, omitted, err := readNotePassages(name, version, text, notesPassageLimit-len(passages)-plan.Omitted)
		if err != nil {
			return plan, nil, err
		}
		plan.Omitted += omitted.count
		plan.Sources = append(plan.Sources, noteSource{File: name, SHA256: version, Bytes: len(data),
			Passages: len(chunks), Omitted: omitted.count, Skipped: omitted.sample,
		})
		passages = append(passages, chunks...)
	}
	plan.Snapshot = digestNoteValue(versions)
	plan.Passages = len(passages)
	plan.Observed = time.Now().UTC().Format(time.RFC3339)
	if opts.snapshot != "" && !strings.EqualFold(opts.snapshot, plan.Snapshot) {
		return plan, nil, errors.New("the snapshot changed. Review a fresh notes plan before continuing")
	}
	return plan, passages, nil
}

func (c *cli) cmdNotes(args []string) error {
	if len(args) == 0 || (len(args) == 1 && args[0] == "--pretty") || cliArgPresent(args, "help", "h") {
		return c.emitUsage(notesUsage)
	}
	if args[0] != "ask" && args[0] != "plan" && args[0] != "verify" {
		return errors.New("choose notes plan, notes ask or notes verify")
	}
	opts, err := parseNotesOptions(args[0], args[1:])
	if err != nil {
		return err
	}
	plan, passages, err := prepareNotes(opts)
	if err != nil {
		return err
	}
	if args[0] == "plan" {
		plan.indexLinks(passages)
		return c.emit(plan, opts.pretty)
	}
	if args[0] == "verify" {
		report, err := verifySelectedNotes(opts, plan, passages)
		if err != nil {
			return err
		}
		return c.emit(report, opts.pretty)
	}
	review, err := selectNoteExcerpts(opts, plan, passages)
	if err != nil {
		return err
	}
	return c.emit(review, opts.pretty)
}
