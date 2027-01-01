package main

import (
	"bytes"
	"encoding/json"
	"errors"
)

var errCurrentStateDigestMismatch = errors.New("current-state generation manifest does not match durable state")

// Older writers could split a UTF-8 rune while clipping a summary. Go's JSON
// encoder writes an invalid byte as an escaped replacement character. Reading
// that JSON produces a valid rune, which subsequently encodes as literal UTF-8.
// Verify the original serialized rows against the unchanged manifest and every
// project card before allowing a one-time, transaction-backed re-encoding.
func (m *memoryStore) verifyEscapedStateShardsLocked(candidates []int) (map[int]struct{}, error) {
	type wireRow struct {
		Key   string          `json:"key"`
		State json.RawMessage `json:"state"`
	}
	digest := func(rows []wireRow) (string, error) {
		raw, err := json.Marshal(rows)
		if err != nil {
			return "", err
		}
		return "sha256:" + sha256Hex(string(raw)), nil
	}
	recode := map[int]struct{}{}
	for _, shard := range candidates {
		raw, err := readMemoryCurrentStateShard(m.currentStateShardPath(shard), memoryEdgeLogMaxRecoveryBytes)
		if err != nil {
			return nil, err
		}
		raw = bytes.TrimSpace(raw)
		normalized := m.currentStateShardPayloads[shard]
		if bytes.Equal(raw, normalized) {
			continue
		}
		// Only this exact encoding difference qualifies. Preserve literal backslashes.
		if !bytes.Equal(normalizeEscapedReplacements(raw), normalized) {
			return nil, errCurrentStateDigestMismatch
		}
		var payload struct {
			Entries []json.RawMessage `json:"entries"`
		}
		if err := json.Unmarshal(raw, &payload); err != nil {
			return nil, err
		}
		rows := make([]wireRow, 0, len(payload.Entries))
		projects := map[string][]wireRow{}
		for _, entry := range payload.Entries {
			var state memoryCurrentState
			if err := json.Unmarshal(entry, &state); err != nil {
				return nil, err
			}
			row := wireRow{Key: memoryStoreKey(state.Entry.Project, state.Entry.FileName), State: entry}
			rows = append(rows, row)
			project := normalizeCurrentKeyIndexProject(state.Entry.Project)
			projects[project] = append(projects[project], row)
		}
		m.currentStateShardDigests[shard], err = digest(rows)
		if err != nil {
			return nil, err
		}
		for project, subset := range projects {
			leaves := m.currentStateProjectShardDigests[project]
			if leaves == nil {
				return nil, errCurrentStateDigestMismatch
			}
			leaves[shard], err = digest(subset)
			if err != nil {
				return nil, err
			}
		}
		recode[shard] = struct{}{}
	}
	if len(recode) == 0 {
		return nil, errCurrentStateDigestMismatch
	}
	loaded, err := m.loadCurrentStateGenerationManifestLocked()
	if err != nil {
		return nil, err
	}
	if !loaded || m.currentStateGenerationManifestVersion != memoryCurrentStateGenerationVersion {
		return nil, errCurrentStateDigestMismatch
	}
	return recode, nil
}

func normalizeEscapedReplacements(raw []byte) []byte {
	out := make([]byte, 0, len(raw))
	for len(raw) > 0 {
		if bytes.HasPrefix(raw, []byte(`\\`)) {
			out = append(out, raw[:2]...)
			raw = raw[2:]
		} else if bytes.HasPrefix(raw, []byte(`\ufffd`)) {
			out = append(out, "\uFFFD"...)
			raw = raw[6:]
		} else {
			out = append(out, raw[0])
			raw = raw[1:]
		}
	}
	return out
}
