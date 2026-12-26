package main

import (
	"crypto/sha256"
	"slices"
	"strings"
	"time"
)

// Retain one set of candidate IDs per store. The sparse case covers
// every match and link source, even pending, expired and reverse-only rows.
// Never retain query text, claim contents, decisions or authority checks.
const synthesisCandidateLimit = 128

type synthesisCandidates struct {
	key          [sha256.Size]byte
	ids          []string
	coveredLimit int // zero for complete sets, positive for a static prefix
}

func synthesisCandidateKey(project, topic string, sets [][]string) ([sha256.Size]byte, bool) {
	// Tokens contain only ASCII letters and digits. Delimit the individual
	// findings because matching uses a maximum over sets, not a union.
	var b strings.Builder
	if len(project)+len(topic) > 1024 || strings.IndexByte(project, 0) >= 0 || strings.IndexByte(topic, 0) >= 0 {
		return [sha256.Size]byte{}, false
	}
	b.WriteString(project)
	b.WriteByte(0)
	b.WriteString(topic)
	for _, set := range sets {
		b.WriteByte(0)
		for _, word := range set {
			if b.Len()+len(word) > 2048 {
				return [sha256.Size]byte{}, false
			}
			b.WriteString(word)
			b.WriteByte(' ')
		}
	}
	return sha256.Sum256([]byte(b.String())), true
}

// All writes hold mu exclusively. Readers may replace the slot while
// holding RLock, but only the writer can mutate a published slice.
func (s *temporalClaimStore) noteSynthesisChangeLocked(id string) {
	entry := s.synthesis.Load()
	if entry == nil {
		return
	}
	// Even a replacement of a winner can promote a previously omitted ID.
	if entry.coveredLimit != 0 {
		s.synthesis.Store(nil)
		return
	}
	if slices.Contains(entry.ids, id) {
		return
	}
	// Append even a previously irrelevant write. The next read will check
	// current scope, text and edges. No tokenization on the write path.
	if len(entry.ids) >= synthesisCandidateLimit {
		s.synthesis.Store(nil)
		return
	}
	entry.ids = append(entry.ids, id)
}

// Rank the scoped ledger before truncating it. Keep only compact keys until
// both the evidence and its one-hop neighborhood have been selected.
func (s *temporalClaimStore) synthesisClaims(project, topic, query string, findings []any, asOf time.Time, limit int) []temporalClaim {
	if s == nil || !s.enabled || project == "" || limit < 1 {
		return nil
	}
	limit = min(limit, 32)
	if asOf.IsZero() {
		asOf = time.Now().UTC()
	}
	var sets [][]string
	maxTerms := 0
	add := func(text string) {
		if terms := synthesisPackQueryTokens(text); len(terms) > 0 {
			sets = append(sets, terms)
			maxTerms = max(maxTerms, len(terms))
		}
	}
	add(query)
	for _, f := range findings {
		add(anyToString(anyMap(f)["text"]))
	}
	// A tokenless query must not make every claim in the project relevant.
	if len(sets) == 0 {
		return nil
	}
	prefix := topic + "/"
	inScope := func(p, path string) bool {
		return strings.EqualFold(project, p) && (topic == "" || path == topic || strings.HasPrefix(path, prefix))
	}
	scoreText := func(c *temporalClaim) int {
		text := c.searchText
		best := 0

		if text == "" {
			text = temporalClaimSearchText(*c)
		}
		for _, terms := range sets {
			if len(terms) > best {
				best = max(best, temporalTextScore(text, terms))
			}
		}
		return best
	}
	var conflict temporalRank
	considerConflict := func(c *temporalClaim, score int) {
		if score == 0 {
			return
		}
		key := temporalRank{id: c.ClaimID, score: score, status: "active", confidence: c.Confidence, updatedAt: c.UpdatedAt}
		if conflict.id == "" || compareTemporalRank(key, conflict) < 0 {
			conflict = key
		}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	direct := make(temporalRankHeap, 0, min(limit, len(s.claims)))
	// Sparse graphs only need a few IDs for reverse edges. Fall back to
	// a second scan for dense graphs rather than retaining an unbounded index.
	var linkedIDs []string
	var key [sha256.Size]byte
	eligible := false
	if len(s.claims) > synthesisCandidateLimit {
		key, eligible = synthesisCandidateKey(project, topic, sets)
	}
	prior := s.synthesis.Load()
	hit := eligible && prior != nil && prior.key == key &&
		(prior.coveredLimit == 0 || limit <= prior.coveredLimit)
	collect := eligible && !hit
	var buffer [synthesisCandidateLimit]string
	matched := buffer[:0]
	var timeDependent bool
	visit := func(c temporalClaim) {
		if !inScope(c.Project, c.TopicPath) {
			return
		}
		linked := len(c.Contradicts)+len(c.CausedBy)+len(c.Supersedes) > 0
		if len(linkedIDs) <= synthesisCandidateLimit && linked {
			linkedIDs = append(linkedIDs, c.ClaimID)
		}
		best := scoreText(&c)
		if collect && (best > 0 || linked) {
			if len(matched) == synthesisCandidateLimit {
				collect = false
			} else {
				matched = append(matched, c.ClaimID)
			}
		}
		if len(c.Contradicts) > 0 && temporalClaimStatusAt(c, asOf) == "active" {
			for _, id := range c.Contradicts {
				target, ok := s.claims[id]
				if !ok || !inScope(target.Project, target.TopicPath) || temporalClaimStatusAt(target, asOf) != "active" {
					continue
				}
				// Even a weak match with a real current dispute must survive a
				// dense page of higher-scoring but uncontested direct hits.
				considerConflict(&c, best)
				considerConflict(&target, scoreText(&target))
			}
		}
		if best == 0 {
			return
		}
		timeDependent = timeDependent || c.ValidFrom != "" || c.ValidTo != ""
		c.Status = temporalClaimStatusAt(c, asOf)
		// Disjoint score ranges preserve active > historical > pending.
		score := best - temporalClaimInfluenceRank(c)*(maxTerms+1)
		direct.offer(temporalRank{id: c.ClaimID, updatedAt: c.UpdatedAt, status: c.Status, score: score, confidence: c.Confidence}, limit)
	}
	if hit {
		for _, id := range prior.ids {
			visit(s.claims[id])
		}
	} else {
		for _, c := range s.claims {
			visit(c)
		}
		if collect {
			s.synthesis.Store(&synthesisCandidates{key: key, ids: slices.Clone(matched)})
		} else if eligible && !timeDependent && len(linkedIDs) == 0 && len(direct) == limit {
			// With no links anywhere in scope and no time boundaries on
			// matches, rank is fixed until a write. The heap covers every
			// smaller limit, including ties resolved by claim ID. Keep
			// just these IDs and rank them again on the next read.
			ids := make([]string, len(direct))
			for i, r := range direct {
				ids[i] = r.id
			}
			s.synthesis.Store(&synthesisCandidates{key: key, ids: ids, coveredLimit: limit})
		}
	}
	if len(direct) == 0 {
		return nil
	}
	slices.SortFunc(direct, compareTemporalRank)
	if conflict.id != "" {
		// Reserve a slot before expansion. The opponent is chosen under
		// the same lock regardless of which side declared the edge.
		index := slices.IndexFunc(direct, func(r temporalRank) bool { return r.id == conflict.id })
		if index < 0 {
			index = len(direct) - 1
		}
		copy(direct[1:index+1], direct[:index])
		direct[0] = conflict
	}
	var neighbors temporalRankHeap
	var opponents map[string]temporalRank
	if len(linkedIDs) > 0 {
		neighbors, opponents = s.synthesisNeighborsLocked(direct, linkedIDs, inScope, asOf, limit)
	}
	out := make([]temporalClaim, 0, min(limit, len(direct)+len(neighbors)))
	seen := map[string]bool{}
	emit := func(r temporalRank) {
		if len(out) == limit || seen[r.id] {
			return
		}
		c := s.claims[r.id]
		c.Status = r.status
		out = append(out, c)
		seen[r.id] = true
	}
	for _, r := range direct {
		emit(r)
		if other, ok := opponents[r.id]; ok {
			emit(other)
		}
	}
	for _, r := range neighbors {
		emit(r)
	}
	// Missing edges remain unresolved. An omitted target known to be
	// noncurrent in this scope cannot become a present-day conflict.
	for i, c := range out {
		if len(c.Contradicts) == 0 {
			continue
		}
		ids := make([]string, 0, len(c.Contradicts))
		for _, id := range c.Contradicts {
			if !seen[id] {
				if t, ok := s.claims[id]; ok && inScope(t.Project, t.TopicPath) && temporalClaimStatusAt(t, asOf) != "active" {
					continue
				}
			}
			ids = append(ids, id)
		}
		out[i].Contradicts = ids
	}
	return out
}

// One current opponent travels with its anchor, even when many other claims
// point at that anchor. Keep the remaining neighborhood bounded as well.
func (s *temporalClaimStore) synthesisNeighborsLocked(direct []temporalRank, linkedIDs []string, inScope func(string, string) bool, asOf time.Time, limit int) (temporalRankHeap, map[string]temporalRank) {
	anchors := make(map[string]bool, len(direct))
	forward := map[string]bool{}
	opponents := map[string]temporalRank{}
	var neighbors temporalRankHeap
	pair := func(id string, r temporalRank) {
		if !anchors[id] || r.status != "active" {
			return
		}
		if prev, ok := opponents[id]; !ok || compareTemporalRank(r, prev) < 0 {
			opponents[id] = r
		}
	}
	for _, r := range direct {
		anchors[r.id] = r.status == "active"
		c := s.claims[r.id]
		for _, ids := range [][]string{c.Contradicts, c.CausedBy, c.Supersedes} {
			for _, id := range ids {
				forward[id] = true
			}
		}
		for _, id := range c.Contradicts {
			if t, ok := s.claims[id]; ok && inScope(t.Project, t.TopicPath) {
				pair(r.id, temporalRank{id: id, updatedAt: t.UpdatedAt, status: temporalClaimStatusAt(t, asOf), confidence: t.Confidence})
			}
		}
	}
	visit := func(c temporalClaim) {
		linked := forward[c.ClaimID]
		for _, ids := range [][]string{c.Contradicts, c.CausedBy, c.Supersedes} {
			for _, id := range ids {
				if _, ok := anchors[id]; ok {
					linked = true
					break
				}
			}
		}
		if !linked || !inScope(c.Project, c.TopicPath) {
			return
		}
		c.Status = temporalClaimStatusAt(c, asOf)
		r := temporalRank{id: c.ClaimID, updatedAt: c.UpdatedAt, status: c.Status, confidence: c.Confidence}
		for _, id := range c.Contradicts {
			pair(id, r)
		}
		if _, already := anchors[c.ClaimID]; !already {
			r.score = -temporalClaimInfluenceRank(c)
			neighbors.offer(r, limit)
		}
	}
	if len(linkedIDs) > synthesisCandidateLimit {
		for _, c := range s.claims {
			visit(c)
		}
	} else {
		for _, id := range linkedIDs {
			if !forward[id] {
				visit(s.claims[id])
			}
		}
		for id := range forward {
			if c, ok := s.claims[id]; ok {
				visit(c)
			}
		}
	}
	slices.SortFunc(neighbors, compareTemporalRank)
	return neighbors, opponents
}

// The proof gate must still see missing causes and unresolved opposition.
// Filter only the serialized links, without mutating the ledger's slices.
func synthesisClaimMaps(rows []temporalClaim) []any {
	visible := make(map[string]struct{}, len(rows))
	for _, c := range rows {
		visible[c.ClaimID] = struct{}{}
	}
	out := temporalClaimMaps(rows)
	for i, c := range rows {
		row := anyMap(out[i])
		row["contradicts"] = synthesisVisibleIDs(c.Contradicts, visible)
		row["caused_by"] = synthesisVisibleIDs(c.CausedBy, visible)
		row["supersedes"] = synthesisVisibleIDs(c.Supersedes, visible)
	}
	return out
}

func synthesisVisibleIDs[T any](ids []string, visible map[string]T) []any {
	out := []any{}
	for _, id := range ids {
		if _, ok := visible[id]; ok {
			out = append(out, id)
		}
	}
	return out
}
