package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"reflect"
	"slices"
	"time"
)

// Read one JSON value without silently collapsing a repeated field. A review
// has at most an object, an evidence array and one object per excerpt.
func noteCheckValue(decoder *json.Decoder, depth int) (any, error) {
	token, err := decoder.Token()
	if err != nil {
		return nil, err
	}
	delim, container := token.(json.Delim)
	if !container {
		return token, nil
	}
	if depth >= 3 || (delim != '{' && delim != '[') {
		return nil, errors.New("unexpected review structure")
	}
	var value any
	if delim == '{' {
		obj := make(map[string]any)
		for decoder.More() {
			key, err := decoder.Token()
			if err != nil {
				return nil, err
			}
			name, ok := key.(string)
			if _, present := obj[name]; !ok || present {
				return nil, errors.New("invalid review field")
			}
			item, err := noteCheckValue(decoder, depth+1)
			if err != nil {
				return nil, err
			}
			obj[name] = item
		}
		value = obj
	} else {
		list := make([]any, 0)
		for decoder.More() {
			if len(list) == 8 {
				return nil, errors.New("too many excerpts")
			}
			item, err := noteCheckValue(decoder, depth+1)
			if err != nil {
				return nil, err
			}
			list = append(list, item)
		}
		value = list
	}
	_, err = decoder.Token()
	return value, err
}

func noteCheckObject(data []byte) (map[string]any, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	value, err := noteCheckValue(decoder, 0)
	obj, ok := value.(map[string]any)
	if err == nil && ok {
		if _, end := decoder.Token(); end == io.EOF {
			return obj, nil
		}
	}
	return nil, errors.New("use a single saved notes ask review with no duplicate fields")
}

// Ignore only annotations that a second reading cannot establish. They do
// not appear in the check result. Never derive a path from a saved field.
func stripReviewAnnotations(saved map[string]any, files []string) error {
	invalid := errors.New("invalid saved review metadata")
	observed, _ := saved["observed_at"].(string)
	if _, err := time.Parse(time.RFC3339, observed); err != nil || len(observed) > 32 {
		return invalid
	}
	if reader, ok := saved["reader"]; ok && reader != "browser" {
		return invalid
	}
	if sample, ok := saved["sample"]; ok {
		if _, valid := sample.(bool); !valid {
			return invalid
		}
	}
	if typed, ok := saved["typed_file"]; ok {
		name, _ := typed.(string)
		if saved["reader"] != "browser" || !slices.Contains(files, name) {
			return invalid
		}
	}
	for _, k := range []string{"observed_at", "reader", "sample", "typed_file"} {
		delete(saved, k)
	}
	return nil
}

func verifySelectedNotes(opts notesOptions, plan notesPlan, passages []notePassage) (map[string]any, error) {
	root, err := os.OpenRoot(".")
	if err != nil {
		return nil, errors.New("cannot open the current notes directory")
	}
	defer root.Close()
	data, err := openSelectedNote(root, opts.review, notesFileBytes)
	if err != nil {
		return nil, errors.New("select a regular UTF-8 review up to 256 KiB without symlinks")
	}
	saved, err := noteCheckObject(data)
	if err != nil {
		return nil, err
	}
	if saved["schema_id"] != plan.Schema || saved["mode"] != "ask" {
		return nil, errors.New("use a saved notes ask review")
	}
	if saved["project"] != opts.project || saved["query"] != opts.query {
		return nil, errors.New("the saved project or question differs from the expected input")
	}
	if saved["selection_sha256"] != plan.Selection {
		return nil, errors.New("the selection differs. Choose all original files, including any without quotes")
	}
	if saved["snapshot_sha256"] != plan.Snapshot {
		return nil, errors.New("the snapshot changed. Run notes ask again and review the differences")
	}
	if err := stripReviewAnnotations(saved, opts.files); err != nil {
		return nil, err
	}
	excerpts, ok := saved["evidence"].([]any)
	if !ok {
		return nil, errors.New("invalid evidence in the saved review")
	}

	// v1 omits the original limit and byte budget. Rebuild the full eight-row
	// window internally, then compare only the returned prefix and all counts.
	opts.limit, opts.maxBytes, opts.pretty = 8, notesFileBytes, false
	fresh, err := selectNoteExcerpts(opts, plan, passages)
	if err != nil {
		return nil, err
	}
	mismatch := errors.New("the saved counts or ranked excerpts differ. Inspect a fresh notes ask result")
	n := len(excerpts)
	if n > len(fresh.Evidence) {
		return nil, mismatch
	}
	fresh.Evidence = fresh.Evidence[:n]
	fresh.LeftOut = fresh.Matched - n
	if n == 0 && fresh.Matched > 0 {
		fresh.Result = "budget_too_small"
	}
	encoded, err := json.Marshal(fresh)
	if err != nil {
		return nil, err
	}
	expected, err := noteCheckObject(encoded)
	if err != nil {
		return nil, err
	}
	delete(expected, "observed_at")
	if !reflect.DeepEqual(saved, expected) {
		return nil, mismatch
	}
	return map[string]any{
		"schema_id": "contextlattice.notes.verify.v1", "ok": true, "scope": "snapshot_and_ranked_prefix",
		"result": fresh.Result, "files_checked": fresh.SourceCount, "excerpts_checked": n,
		"omitted_passages": fresh.Omitted, "omitted_matches": fresh.LeftOut,
	}, nil
}
