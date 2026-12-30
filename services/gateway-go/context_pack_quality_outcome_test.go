package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestContextPackQualityOutcomeIsIdempotentAndCalibrationAware(t *testing.T) {
	ledgerPath := filepath.Join(t.TempDir(), "context-pack-quality.ndjson")
	t.Setenv("GO_CONTEXT_PACK_QUALITY_LEDGER_PATH", ledgerPath)
	t.Setenv("GO_CONTEXT_PACK_QUALITY_LEDGER_ENABLED", "true")

	telemetry := newContextPackQualityTelemetry(20)
	telemetry.recordQuality(map[string]any{"sample_id": "cpq-1", "project": "contextlattice", "task_id": "task-1"})
	telemetry.recordQuality(map[string]any{"sample_id": "cpq-2", "project": "contextlattice", "task_id": "task-2"})
	srv := &server{contextPackQuality: telemetry}
	success := map[string]any{
		"outcome_id":           "task_task-1_cpq-1",
		"sample_id":            "cpq-1",
		"task_id":              "task-1",
		"project":              "contextlattice",
		"first_pass_success":   true,
		"repair_required":      false,
		"calibration_eligible": true,
		"outcome_source":       "task_agent_worker.gateway_inference",
		"outcome_class":        "success",
	}
	post := func(payload map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		response := httptest.NewRecorder()
		srv.telemetryContextPackQualityOutcomeRoute(response, httptest.NewRequest(http.MethodPost, "/telemetry/context-pack-quality/outcome", bytes.NewReader(raw)))
		return response
	}
	if response := post(success); response.Code != http.StatusOK {
		t.Fatalf("expected first authoritative outcome, got %d: %s", response.Code, response.Body.String())
	}
	if response := post(success); response.Code != http.StatusOK {
		t.Fatalf("expected duplicate authoritative outcome, got %d: %s", response.Code, response.Body.String())
	}
	infrastructureFailure := map[string]any{
		"outcome_id":           "task_task-2_cpq-2",
		"sample_id":            "cpq-2",
		"task_id":              "task-2",
		"project":              "contextlattice",
		"first_pass_success":   false,
		"repair_required":      false,
		"calibration_eligible": false,
		"outcome_source":       "task_agent_worker.runner_adapter",
		"outcome_class":        "infrastructure_failure",
	}
	if response := post(infrastructureFailure); response.Code != http.StatusOK {
		t.Fatalf("expected non-calibration authoritative outcome, got %d: %s", response.Code, response.Body.String())
	}

	snapshot := telemetry.snapshot()
	if got := anyToInt(snapshot["outcome_sample_count"], 0); got != 2 {
		t.Fatalf("expected two observed outcomes, got %d", got)
	}
	if got := anyToInt(snapshot["calibration_outcome_sample_count"], 0); got != 1 {
		t.Fatalf("expected one calibration-eligible outcome, got %d", got)
	}
	if got := anyToFloat(snapshot["observed_first_pass_success_rate"]); got != 1 {
		t.Fatalf("infrastructure failure must not lower context calibration rate, got %v", got)
	}

	reloaded := newContextPackQualityTelemetry(20)
	reloadedSnapshot := reloaded.snapshot()
	if got := anyToInt(reloadedSnapshot["outcome_sample_count"], 0); got != 2 {
		t.Fatalf("expected persisted outcomes to reload once each, got %d", got)
	}
	reloadedServer := &server{contextPackQuality: reloaded}
	if raw, err := json.Marshal(success); err != nil {
		t.Fatal(err)
	} else {
		response := httptest.NewRecorder()
		reloadedServer.telemetryContextPackQualityOutcomeRoute(response, httptest.NewRequest(http.MethodPost, "/telemetry/context-pack-quality/outcome", bytes.NewReader(raw)))
		if response.Code != http.StatusOK {
			t.Fatalf("expected replay after restart to remain idempotent, got %d: %s", response.Code, response.Body.String())
		}
	}
	raw, err := os.ReadFile(ledgerPath)
	if err != nil {
		t.Fatalf("read outcome ledger: %v", err)
	}
	if got := len(strings.Split(strings.TrimSpace(string(raw)), "\n")); got != 4 {
		t.Fatalf("expected two quality samples plus two durable outcomes, got %d rows", got)
	}
}

func TestContextPackOutcomeCalibrationRequiresObservedConsistentFirstPass(t *testing.T) {
	t.Setenv("GO_CONTEXT_PACK_QUALITY_LEDGER_ENABLED", "true")
	t.Setenv("GO_CONTEXT_PACK_QUALITY_LEDGER_PATH", filepath.Join(t.TempDir(), "quality.ndjson"))
	telemetry := newContextPackQualityTelemetry(20)
	srv := &server{contextPackQuality: telemetry}
	for i, report := range []map[string]any{
		{"first_pass_success": true, "success_first_pass": true, "succeeded_first_pass": true, "repair_required": false, "repair": false},
		{"success_first_pass": false, "needed_repair": true, "retry_count": 2},
		{"first_pass_success": true, "succeeded_first_pass": false},
		{"first_pass_success": false, "success_first_pass": true},
		{"first_pass_success": true, "repair_required": false, "repair": true},
		{"first_pass_success": false, "repair": false, "needed_repair": true},
		{"first_pass_success": true, "success_first_pass": "yes"},
		{"first_pass_success": true, "needed_repair": nil},
		{"provider_total_tokens": 17, "calibration_eligible": true},
		{"repair_required": false},
		{"first_pass_success": true, "retry_count": 1},
		{"first_pass_success": true, "repair_required": true},
		{"first_pass_success": "yes"},
		{"first_pass_success": true, "calibration_eligible": false},
		{"first_pass_success": true, "utility": map[string]any{"verification_passed": false}},
		{"first_pass_success": true, "verification_passed": false},
		{"first_pass_success": true, "verification_passed": false, "utility": map[string]any{"verification_passed": true}},
	} {
		id := "sample_evidence_" + anyToString(i)
		telemetry.recordQuality(map[string]any{"sample_id": id, "project": "alpha"})
		report["sample_id"], report["project"], report["outcome_id"] = id, "alpha", "outcome_"+id
		data, err := json.Marshal(report)
		if err != nil {
			t.Fatal(err)
		}
		for attempt := 0; attempt < 2; attempt++ {
			response := httptest.NewRecorder()
			srv.telemetryContextPackQualityOutcomeRoute(response, httptest.NewRequest(http.MethodPost, "/telemetry/context-pack-quality/outcome", bytes.NewReader(data)))
			if response.Code != http.StatusOK {
				t.Fatalf("sample %d: %d %s", i, response.Code, response.Body.String())
			}
		}
	}
	for _, ledger := range []*contextPackQualityTelemetry{telemetry, newContextPackQualityTelemetry(20)} {
		snapshot := ledger.snapshot()
		if ledger.outcomeCount != 17 || ledger.calibrationOutcomeCount != 2 || ledger.totalProviderTotalTokens != 17 || ledger.totalRetryCount != 2 ||
			anyToFloat(snapshot["observed_first_pass_success_rate"]) != 0.5 ||
			anyToInt(snapshot["observed_retry_sample_count"], 0) != 1 ||
			anyToFloat(snapshot["observed_average_retry_count"]) != 2 ||
			anyToFloat(ledger.aggregateSignalSufficientStatistics()["average_retry_count"]) != 2 {
			t.Fatalf("usage or inconsistent feedback changed scoring: records=%d eligible=%d tokens=%d retries=%d rate=%v", ledger.outcomeCount, ledger.calibrationOutcomeCount, ledger.totalProviderTotalTokens, ledger.totalRetryCount, snapshot["observed_first_pass_success_rate"])
		}
	}
}

func TestContextPackOutcomeRetryCoverageDistinguishesMissingAndZero(t *testing.T) {
	t.Setenv("GO_CONTEXT_PACK_QUALITY_LEDGER_ENABLED", "true")
	t.Setenv("GO_CONTEXT_PACK_QUALITY_LEDGER_PATH", filepath.Join(t.TempDir(), "quality.ndjson"))
	ledger := newContextPackQualityTelemetry(20)
	var rows []map[string]any
	for n, report := range []map[string]any{{}, {"retries": 0}, {"retry_count": 2}} {
		id := "retry_case_" + anyToString(n)
		sample := map[string]any{"sample_id": id, "project": "alpha"}
		ledger.recordQuality(sample)
		report["sample_id"], report["outcome_id"], report["project"], report["first_pass_success"] = id, "outcome_"+id, "alpha", false
		entry := contextPackQualityOutcomeFromSample(report)
		data, err := json.Marshal(report)
		if err != nil {
			t.Fatal(err)
		}
		response := httptest.NewRecorder()
		srv := &server{contextPackQuality: ledger}
		srv.telemetryContextPackQualityOutcomeRoute(response, httptest.NewRequest(http.MethodPost, "/telemetry/context-pack-quality/outcome", bytes.NewReader(data)))
		if response.Code != http.StatusOK {
			t.Fatalf("retry test %d: %d %s", n, response.Code, response.Body.String())
		}
		rows = append(rows, entry)
		metrics := contextPolicyMetrics(rows)
		loaded := newContextPackQualityTelemetry(20)
		stats := loaded.snapshot()
		if n == 0 {
			if stats["observed_average_retry_count"] != nil || metrics["average_retry_count"] != nil || loaded.aggregateSignalSufficientStatistics()["average_retry_count"] != nil ||
				!strings.Contains(proofTimelineOutcomeCandidate(entry).Summary, "unreported") {
				t.Fatal("missing retry count was reported as zero")
			}
			continue
		}
		want := float64(n - 1)
		if anyToInt(stats["observed_retry_sample_count"], -1) != n || stats["observed_average_retry_count"] != want ||
			metrics["average_retry_count"] != want || loaded.aggregateSignalSufficientStatistics()["average_retry_count"] != want {
			t.Fatalf("observations %d: count=%v mean=%v policy=%v", n, stats["observed_retry_sample_count"], stats["observed_average_retry_count"], metrics["average_retry_count"])
		}
	}
}
