package main

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

var errCurrentStateSearchIndexUnavailable = errors.New("current-state search index unavailable")

type currentStateSearchStats struct {
	ProjectDocuments int
	ProjectTopics    int
	TopicsScanned    int
	Scanned          int
	Matched          int
	ExactMatched     int
	AncestorMatched  int
	AncestorUsed     bool
	AncestorPrefix   string
	AncestorDepth    int
	AncestorPrefixes []string
	ScopeExhaustive  bool
	IndexGeneration  uint64
}

// Capture only immutable fields consumed after releasing the read lock. A
// memoryStoreEntry also carries slices and maps that this search never reads.
type currentStateSearchCandidate struct {
	project, file, summary string
	eventID, contentHash   string
	createdAt, lastAccess  string
	lifecycle, storageTier string
	confidence             float64
	legalHold              bool
	effectiveHorizon       int
	indexedLastTouch       time.Time
}

type currentStateSearchTopic struct {
	path, ancestorPrefix string
	ancestorDistance     int
	entries              []currentStateSearchCandidate
}

type currentStateSearchHit struct {
	topic      *currentStateSearchTopic
	entry      *currentStateSearchCandidate
	score      float64
	created    time.Time
	hasCreated bool
	identity   string
}

// Exact rows break score ties by valid creation time, newest first. Ancestors
// use distance first and ignore creation time. Both finish with file identity.
func (h currentStateSearchHit) outranks(other currentStateSearchHit) bool {
	if h.topic.ancestorDistance != other.topic.ancestorDistance {
		return h.topic.ancestorDistance < other.topic.ancestorDistance
	}
	if h.score != other.score {
		return h.score > other.score
	}
	if h.topic.ancestorDistance == 0 {
		if h.hasCreated != other.hasCreated {
			return h.hasCreated
		}
		if h.hasCreated && !h.created.Equal(other.created) {
			return h.created.After(other.created)
		}
	}
	return h.identity < other.identity
}

// The public limit is at most 100. Insert after equal entries to preserve
// stable ordering. Neither the ranking window nor its backing array grows.
func retainCurrentStateHit(hits []currentStateSearchHit, h currentStateSearchHit) []currentStateSearchHit {
	if cap(hits) == 0 || (len(hits) == cap(hits) && !h.outranks(hits[len(hits)-1])) {
		return hits
	}
	pos := sort.Search(len(hits), func(i int) bool { return h.outranks(hits[i]) })
	if len(hits) < cap(hits) {
		hits = hits[:len(hits)+1]
	}
	copy(hits[pos+1:], hits[pos:])
	hits[pos] = h
	return hits
}

func (h currentStateSearchHit) row() map[string]any {
	entry := h.entry
	row := map[string]any{
		"project":              entry.project,
		"file":                 entry.file,
		"summary":              entry.summary,
		"score":                h.score,
		"source":               sourceTopicRollup,
		"topic_path":           h.topic.path,
		"created_at":           entry.createdAt,
		"confidence":           entry.confidence,
		"horizon_days":         entry.effectiveHorizon,
		"event_id":             entry.eventID,
		"content_hash":         entry.contentHash,
		"lifecycle":            entry.lifecycle,
		"storage_tier":         entry.storageTier,
		"legal_hold":           entry.legalHold,
		"projection_authority": "current_event",
		"retrieval_lane":       "current_state_index",
		"retrieval_scope":      currentStateRetrievalScopeExact,
	}
	if h.topic.ancestorDistance > 0 {
		row["retrieval_scope"] = currentStateRetrievalScopeAncestor
		row["retrieval_ancestor_prefix"] = h.topic.ancestorPrefix
		row["retrieval_ancestor_distance"] = h.topic.ancestorDistance
	}
	return row
}

const (
	currentStateRetrievalScopeExact    = "exact_topic"
	currentStateRetrievalScopeAncestor = "nearest_topic_ancestor"
)

// searchCurrentStateRows is the bounded, file-citing half of the Go-owned
// topic-rollup lane. It searches only the caller-selected project's active
// current-state index and never uses a requested or expected file name as a
// ranking signal. Historical as_of reads deliberately remain on the temporal
// retrieval paths because current state cannot reconstruct an older winner.
func (m *memoryStore) searchCurrentStateRows(
	ctx context.Context,
	query string,
	project string,
	topicPrefix string,
	limit int,
	includeCold bool,
	includeEphemeral bool,
) ([]map[string]any, currentStateSearchStats, error) {
	return m.searchCurrentStateRowsScoped(
		ctx,
		query,
		project,
		topicPrefix,
		limit,
		includeCold,
		includeEphemeral,
		0,
		0,
		0,
	)
}

// searchCurrentStateRowsWithAncestorFallback preserves exact-topic ordering
// and fills a sparse exact result only from the nearest topic ancestor. The
// fallback never crosses projects and never widens to a project-wide scan.
func (m *memoryStore) searchCurrentStateRowsWithAncestorFallback(
	ctx context.Context,
	query string,
	project string,
	topicPrefix string,
	limit int,
	includeCold bool,
	includeEphemeral bool,
	minimumExactRows int,
	minimumExactScore float64,
	minimumAncestorScore float64,
) ([]map[string]any, currentStateSearchStats, error) {
	return m.searchCurrentStateRowsScoped(
		ctx,
		query,
		project,
		topicPrefix,
		limit,
		includeCold,
		includeEphemeral,
		maxInt(1, minimumExactRows),
		clampFloat(minimumExactScore, 0, 1),
		clampFloat(minimumAncestorScore, 0, 1),
	)
}

func (m *memoryStore) searchCurrentStateRowsScoped(
	ctx context.Context,
	query string,
	project string,
	topicPrefix string,
	limit int,
	includeCold bool,
	includeEphemeral bool,
	minimumExactRows int,
	minimumExactScore float64,
	minimumAncestorScore float64,
) ([]map[string]any, currentStateSearchStats, error) {
	stats := currentStateSearchStats{}
	if m == nil || !m.isEnabled() {
		return []map[string]any{}, stats, nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	fence, fenceErr := m.acquireMemoryEdgeLogFenceOptionalContext(ctx)
	if fenceErr != nil {
		return nil, stats, fenceErr
	}
	releaseFence := func() {
		if fence != nil {
			fence.release()
			fence = nil
		}
	}
	defer releaseFence()
	query = strings.TrimSpace(query)
	project = strings.TrimSpace(project)
	topicPrefix = normalizeTopicPathLoose(topicPrefix)
	if query == "" || project == "" {
		return []map[string]any{}, stats, nil
	}
	cleanProject, err := sanitizeMemoryProject(project)
	if err != nil {
		return nil, stats, err
	}
	limit = clampInt(limit, 1, 100)
	ancestorPrefixes := []string{}
	if minimumExactRows > 0 {
		ancestorPrefixes = topicAncestorPrefixes(
			topicPrefix,
			clampInt(envInt("GO_RETRIEVAL_AUTHORITATIVE_CURRENT_STATE_ANCESTOR_MAX_DEPTH", 8), 1, 8),
		)
		stats.AncestorPrefixes = append([]string(nil), ancestorPrefixes...)
		if len(ancestorPrefixes) > 0 {
			stats.AncestorPrefix = ancestorPrefixes[0]
		}
	}
	maxProjectDocuments := clampInt(
		envInt("GO_MEMORY_CURRENT_STATE_SEARCH_MAX_PROJECT_DOCS", 250000),
		1000,
		250000,
	)
	writePolicy := loadWriteIngressPolicy()
	exactStatePaths, exactStateErr := m.exactStatePathsSnapshotWithFenceChecked(fence)
	if exactStateErr != nil {
		return nil, stats, exactStateErr
	}

	// Validate the complete project denominator and capture only the requested
	// topic's immutable state while holding one read lock. The topic projection
	// is maintained atomically with the primary project index, so this lane is
	// proportional to distinct project topics plus selected rows rather than all
	// project documents. Count and generation bindings keep a partial or stale
	// projection fail-closed.
	var selected []currentStateSearchTopic
	m.mu.RLock()
	if m.currentKeysByProject == nil || m.currentKeyCountsByProject == nil ||
		m.currentKeysByProjectTopic == nil || m.currentTopicKeyCountsByProject == nil ||
		m.currentKeyIndexGeneration == nil || m.currentTopicIndexGeneration == nil {
		m.mu.RUnlock()
		return nil, stats, errCurrentStateSearchIndexUnavailable
	}
	projectKey := normalizeCurrentKeyIndexProject(cleanProject)
	keys, keysPresent := m.currentKeysByProject[projectKey]
	expectedCount, countPresent := m.currentKeyCountsByProject[projectKey]
	topics, topicsPresent := m.currentKeysByProjectTopic[projectKey]
	topicKeyCount, topicCountPresent := m.currentTopicKeyCountsByProject[projectKey]
	keyGeneration, keyGenerationPresent := m.currentKeyIndexGeneration[projectKey]
	topicGeneration, topicGenerationPresent := m.currentTopicIndexGeneration[projectKey]
	if !keysPresent && !countPresent {
		if topicsPresent || topicCountPresent || keyGenerationPresent || topicGenerationPresent {
			m.mu.RUnlock()
			return nil, stats, errCurrentStateSearchIndexUnavailable
		}
		m.mu.RUnlock()
		return []map[string]any{}, stats, nil
	}
	if !keysPresent || !countPresent || !topicsPresent || !topicCountPresent ||
		!keyGenerationPresent || !topicGenerationPresent || expectedCount < 0 ||
		topicKeyCount < 0 || len(keys) != expectedCount || topicKeyCount != expectedCount ||
		keyGeneration != topicGeneration {
		m.mu.RUnlock()
		return nil, stats, errCurrentStateSearchIndexUnavailable
	}
	stats.ProjectDocuments = expectedCount
	stats.ProjectTopics = len(topics)
	stats.IndexGeneration = keyGeneration
	if expectedCount > maxProjectDocuments {
		m.mu.RUnlock()
		return nil, stats, fmt.Errorf(
			"%w: project_documents=%d configured_limit=%d",
			errCurrentStateSearchIndexUnavailable,
			expectedCount,
			maxProjectDocuments,
		)
	}
	indexedTopicKeys := 0
	for indexedTopic, topicKeys := range topics {
		select {
		case <-ctx.Done():
			m.mu.RUnlock()
			return nil, stats, ctx.Err()
		default:
		}
		stats.TopicsScanned++
		indexedTopicKeys += len(topicKeys)
		if indexedTopicKeys > topicKeyCount {
			m.mu.RUnlock()
			return nil, stats, errCurrentStateSearchIndexUnavailable
		}
		topicPath := indexedTopic
		if topicPath == currentStateUnscopedTopicBucket {
			continue
		}
		exactTopic := recallEvalTopicMatchesPrefix(topicPath, topicPrefix)
		ancestorDistance := 0
		ancestorPrefix := ""
		if !exactTopic {
			for index, candidatePrefix := range ancestorPrefixes {
				if recallEvalTopicMatchesPrefix(topicPath, candidatePrefix) {
					ancestorDistance = index + 1
					ancestorPrefix = candidatePrefix
					break
				}
			}
		}
		if !exactTopic && ancestorDistance == 0 {
			continue
		}
		batch := currentStateSearchTopic{
			path: topicPath, ancestorDistance: ancestorDistance, ancestorPrefix: ancestorPrefix,
			entries: make([]currentStateSearchCandidate, 0, len(topicKeys)),
		}
		for key := range topicKeys {
			select {
			case <-ctx.Done():
				m.mu.RUnlock()
				return nil, stats, ctx.Err()
			default:
			}
			indexedProject, fileName, keyOK := parseMemoryStoreKeyToken(key)
			state, stateOK := m.currentState[key]
			latestTopic, topicOK := m.latestTopic[key]
			_, primaryKeyPresent := keys[key]
			if !keyOK || !strings.EqualFold(indexedProject, cleanProject) || fileName == "" ||
				!stateOK || state.Tombstone || !topicOK || !primaryKeyPresent ||
				currentStateTopicBucket(latestTopic) != indexedTopic {
				m.mu.RUnlock()
				return nil, stats, errCurrentStateSearchIndexUnavailable
			}
			stats.Scanned++
			effectiveHorizon := m.policy.hotIndexMaxAgeDays
			if specific, ok := m.latestHorizon[key]; ok {
				if specific < 0 {
					effectiveHorizon = 0
				} else {
					effectiveHorizon = specific
				}
			}
			if state.Entry.HorizonDays != 0 {
				effectiveHorizon = maxInt(state.Entry.HorizonDays, 0)
			}
			exactState, exactStateErr := exactStatePathSetContainsChecked(exactStatePaths, state.Entry.Project, state.Entry.FileName)
			if exactStateErr != nil {
				m.mu.RUnlock()
				return nil, stats, exactStateErr
			}
			if !exactState {
				entry := state.Entry
				batch.entries = append(batch.entries, currentStateSearchCandidate{
					project: entry.Project, file: entry.FileName, summary: entry.Summary,
					eventID: entry.EventID, contentHash: entry.ContentHash,
					createdAt: entry.CreatedAt, lastAccess: entry.LastAccess,
					lifecycle: entry.Lifecycle, storageTier: entry.StorageTier,
					confidence: entry.Confidence, legalHold: state.LegalHold,
					effectiveHorizon: effectiveHorizon, indexedLastTouch: m.lastAccess[key],
				})
			}
		}
		if len(batch.entries) > 0 {
			selected = append(selected, batch)
		}
	}
	if indexedTopicKeys != topicKeyCount {
		m.mu.RUnlock()
		return nil, stats, errCurrentStateSearchIndexUnavailable
	}
	m.mu.RUnlock()
	// Candidate capture is the only phase that needs the cross-process writer
	// fence. Ranking and row construction can scan a large topic projection
	// without starving writers; the short revalidation below rejects drift.
	releaseFence()

	// Count every qualifying row even after both top-k windows fill. The
	// fallback decision uses the whole scope, not just the displayed rows.
	scorer := prepareCurrentStateQuery(query)
	// This scratch set is local to a single scan. No returned row holds a reference.
	bodyTokens := make(map[string]struct{})
	exact := make([]currentStateSearchHit, 0, minInt(limit, stats.Scanned))
	var ancestors []currentStateSearchHit
	if len(ancestorPrefixes) > 0 {
		ancestors = make([]currentStateSearchHit, 0, cap(exact))
	}
	qualifiedExact := 0
	for i := range selected {
		topic := &selected[i]
		lexical := scorer.forTopic(topic.path)
		for j := range topic.entries {
			if err := ctx.Err(); err != nil {
				return nil, stats, err
			}
			entry := &topic.entries[j]
			if writePolicy.isDurableMemoryFile(normalizedWrite{project: entry.project, fileName: entry.file}) {
				continue
			}
			entry.lifecycle = normalizeMemoryLifecycle(entry.lifecycle)
			if isEphemeralMemoryIdentity(entry.file, topic.path, entry.summary, entry.lifecycle) ||
				!shouldSurfaceMemoryLifecycle(entry.lifecycle, includeEphemeral) {
				continue
			}
			entry.storageTier = normalizeMemoryStorageTier(entry.storageTier)
			if !includeCold && (entry.storageTier == "deep" || entry.storageTier == "retired") {
				continue
			}
			created, hasCreated := parseTimeBestEffort(entry.createdAt)
			if !includeCold && entry.effectiveHorizon > 0 {
				lastTouch := created
				if parsed, ok := parseTimeBestEffort(entry.lastAccess); ok && (lastTouch.IsZero() || parsed.After(lastTouch)) {
					lastTouch = parsed
				}
				if !entry.indexedLastTouch.IsZero() && (lastTouch.IsZero() || entry.indexedLastTouch.After(lastTouch)) {
					lastTouch = entry.indexedLastTouch
				}
				if !lastTouch.IsZero() && lastTouch.Before(time.Now().UTC().Add(-time.Duration(entry.effectiveHorizon)*24*time.Hour)) {
					continue
				}
			}
			entry.summary = strings.TrimSpace(entry.summary)
			if entry.summary == "" {
				continue
			}
			score := lexical.score(entry.summary, bodyTokens)
			if score <= 0 {
				continue
			}
			stats.Matched++
			hit := currentStateSearchHit{
				topic: topic, entry: entry, score: score, created: created, hasCreated: hasCreated,
				identity: strings.ToLower(entry.project + "\x00" + entry.file),
			}
			if topic.ancestorDistance > 0 {
				stats.AncestorMatched++
				if score < minimumAncestorScore {
					continue
				}
				ancestors = retainCurrentStateHit(ancestors, hit)
			} else {
				stats.ExactMatched++
				if score >= minimumExactScore {
					qualifiedExact++
				}
				exact = retainCurrentStateHit(exact, hit)
			}
		}
	}

	// Only materialize the maps the caller will keep. Finish the last
	// qualifying ancestor level before stopping, subject to the row limit.
	var rows []map[string]any
	if len(exact) > 0 || (qualifiedExact < minimumExactRows && len(ancestors) > 0) {
		rows = make([]map[string]any, 0, minInt(limit, len(exact)+len(ancestors)))
	}
	for _, hit := range exact {
		rows = append(rows, hit.row())
	}
	if qualifiedExact < minimumExactRows {
		qualified := qualifiedExact
		for _, hit := range ancestors {
			distance := hit.topic.ancestorDistance
			if len(rows) >= limit || (stats.AncestorUsed && distance != stats.AncestorDepth && qualified >= minimumExactRows) {
				break
			}
			rows = append(rows, hit.row())
			qualified++
			stats.AncestorUsed = true
			stats.AncestorDepth = distance
			stats.AncestorPrefix = hit.topic.ancestorPrefix
		}
	}
	verifyFence, verifyErr := m.acquireMemoryEdgeLogFenceOptionalContext(ctx)
	if verifyErr != nil {
		return nil, stats, verifyErr
	}
	verifiedExactStatePaths, verifyErr := m.exactStatePathsSnapshotWithFenceChecked(verifyFence)
	if verifyFence != nil {
		verifyFence.release()
	}
	if verifyErr != nil {
		return nil, stats, verifyErr
	}
	if !exactStatePathSetsEqual(exactStatePaths, verifiedExactStatePaths) {
		return nil, stats, errCurrentStateSearchIndexUnavailable
	}
	m.mu.RLock()
	verifiedGeneration, generationOK := m.currentKeyIndexGeneration[projectKey]
	verifiedTopicGeneration, topicGenerationOK := m.currentTopicIndexGeneration[projectKey]
	verifiedCount, countOK := m.currentKeyCountsByProject[projectKey]
	m.mu.RUnlock()
	if !generationOK || !topicGenerationOK || !countOK || verifiedGeneration != stats.IndexGeneration ||
		verifiedTopicGeneration != stats.IndexGeneration || verifiedCount != stats.ProjectDocuments {
		return nil, stats, errCurrentStateSearchIndexUnavailable
	}
	stats.ScopeExhaustive = true
	return rows, stats, nil
}

func nearestTopicAncestor(topicPath string) string {
	normalized := normalizeTopicPathLoose(topicPath)
	separator := strings.LastIndex(normalized, "/")
	if separator <= 0 {
		return ""
	}
	return strings.Trim(normalized[:separator], "/")
}

func topicAncestorPrefixes(topicPath string, maxDepth int) []string {
	normalized := normalizeTopicPathLoose(topicPath)
	maxDepth = clampInt(maxDepth, 1, 8)
	prefixes := make([]string, 0, maxDepth)
	for len(prefixes) < maxDepth {
		normalized = nearestTopicAncestor(normalized)
		if normalized == "" {
			break
		}
		prefixes = append(prefixes, normalized)
	}
	return prefixes
}

type currentStateLexicalQuery struct {
	tokenize func(map[string]struct{}, string)
	tokens   map[string]struct{}
	phrase   string
}

func prepareCurrentStateQuery(query string) currentStateLexicalQuery {
	if normalized, changed := deriveCoverageRescueQueryKeeping(query, 2, func(token string) bool {
		return currentStateTimestampLiteral(token) != ""
	}); changed {
		query = normalized
	}
	// Timestamp annotations must not perturb queries that do not ask for one.
	tokenize := addLexicalTokens
	for _, field := range strings.Fields(query) {
		if currentStateTimestampLiteral(field) != "" || calendarDayLiteral(field) != "" {
			tokenize = addCurrentStateTemporalTokens
			break
		}
	}
	tokens := make(map[string]struct{})
	tokenize(tokens, query)
	return currentStateLexicalQuery{tokenize: tokenize, tokens: tokens, phrase: strings.ToLower(strings.TrimSpace(query))}
}

type currentStateTopicScorer struct {
	query         currentStateLexicalQuery
	topic         string
	topicCoverage float64
}

func (q currentStateLexicalQuery) forTopic(topicPath string) currentStateTopicScorer {
	topic := strings.ReplaceAll(normalizeTopicPathLoose(topicPath), "/", " ")
	scorer := currentStateTopicScorer{query: q, topic: topic}
	topicTokens := make(map[string]struct{})
	q.tokenize(topicTokens, topic)
	if len(topicTokens) > 0 {
		hits := 0
		for token := range topicTokens {
			if _, found := q.tokens[token]; found {
				hits++
			}
		}
		scorer.topicCoverage = float64(hits) / float64(len(topicTokens))
	}
	return scorer
}

func (s currentStateTopicScorer) score(summary string, bodyTokens map[string]struct{}) float64 {
	body := strings.TrimSpace(s.topic + " " + strings.TrimSpace(summary))
	queryTokens := s.query.tokens
	clear(bodyTokens)
	s.query.tokenize(bodyTokens, body)
	if len(queryTokens) == 0 || len(bodyTokens) == 0 {
		return 0
	}
	matched := 0
	for token := range queryTokens {
		if _, exists := bodyTokens[token]; exists {
			matched++
		}
	}
	if matched == 0 {
		return 0
	}
	queryCoverage := float64(matched) / float64(len(queryTokens))
	union := len(queryTokens) + len(bodyTokens) - matched
	jaccard := 0.0
	if union > 0 {
		jaccard = float64(matched) / float64(union)
	}
	score := queryCoverage*0.72 + jaccard*0.20 + s.topicCoverage*0.08
	if strings.Contains(strings.ToLower(body), s.query.phrase) || score > 1 {
		return 1
	}
	return score
}

func currentStateLexicalScore(query, topicPath, summary string) float64 {
	return prepareCurrentStateQuery(query).forTopic(topicPath).score(summary, make(map[string]struct{}))
}

func currentStateTimestampLiteral(token string) string {
	token = strings.Trim(token, "\"'()[]{}<>,;.")
	if len(token) < 20 || len(token) > 64 || token[4] != '-' || token[7] != '-' || (token[10] != 'T' && token[10] != 't') {
		return ""
	}
	parsed, err := time.Parse(time.RFC3339Nano, strings.ToUpper(token))
	if err != nil {
		return ""
	}
	return parsed.UTC().Format(time.RFC3339Nano)
}

func addCurrentStateTemporalTokens(tokens map[string]struct{}, text string) {
	// Replace each complete literal. A mismatched instant must not match
	// through fragments of its local date or wall clock.
	for field := range strings.FieldsSeq(text) {
		if literal := currentStateTimestampLiteral(field); literal != "" {
			tokens["timestamp:"+literal] = struct{}{}
		} else if day := calendarDayLiteral(field); day != "" {
			tokens["day:"+day] = struct{}{}
		} else {
			addLexicalTokens(tokens, field)
		}
	}
}

func currentStateSearchAsOfSupported(raw any) bool {
	value := strings.TrimSpace(anyToString(raw))
	if value == "" {
		return true
	}
	asOf, ok := parseTimeBestEffort(value)
	return ok && !asOf.Before(time.Now().UTC())
}
