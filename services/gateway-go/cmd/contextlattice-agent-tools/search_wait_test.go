package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync/atomic"
	"testing"
	"time"
)

func TestSearchWaitRequestsSlowSourcesAndReportsWhatCameBack(t *testing.T) {
	for _, tc := range []struct {
		name   string
		wait   bool
		reply  string
		status string
		want   string
		count  int
	}{
		{"ordinary", false, "", "", "first", 1},
		{"flat", true, `{"status":"completed","results":[{"file":"final"}]}`, "completed", "final", 1},
		{"nested", true, `{"status":"completed","result":{"results":[{"file":"final"}],"warnings":["notice","late"],"retrieval_lifecycle":{"status":"succeeded"}}}`, "completed", "final", 2},
		{"empty", true, `{"status":"succeeded","result":{"results":[]}}`, "completed", "", 1},
		{"pendingThenDone", true, `{"retrieval_progress":{"status":"completed"},"results":[]}`, "completed", "", 1},
		{"status", true, `{"status":"completed","result":{"result_state":"ready","retrieval_lifecycle":{"status":"succeeded"}}}`, "status_only", "first", 1},
		{"failed", true, `{"status":"failed","results":[{"file":"unfinished"}],"warnings":["failed"]}`, "failed", "first", 2},
		{"failedDetail", true, `{"status":"completed","result":{"ok":false,"results":[]}}`, "failed", "first", 1},
		{"failedLifecycle", true, `{"status":"completed","result":{"retrieval_lifecycle":{"status":"failed"},"results":[]}}`, "failed", "first", 1},
		{"cancelled", true, `{"status":"cancelled","result":{"results":[]}}`, "cancelled", "first", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("CONTEXTLATTICE_SESSION_ID", "")
			var polls, requests atomic.Int32
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/memory/search":
					requests.Add(1)
					var payload map[string]any
					if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
						t.Error(err)
					}
					if payload["project"] != "studio" || asBool(payload["wait_for_slow_sources"]) != tc.wait || asBool(payload["deep_async"]) == tc.wait {
						t.Errorf("unexpected flags for %v", tc.wait)
					}
					_, _ = w.Write([]byte(`{"results":[{"file":"first"}],"warnings":["notice"],"continuation_async":{"token":"abc","poll_url":"/progress"},"retrieval_lifecycle":{"status":"partial","sources":{"returned_now":["one"]}}}`))
				case "/progress":
					polls.Add(1)
					_, _ = w.Write([]byte(tc.reply))
				default:
					t.Error("unexpected request")
					w.WriteHeader(404)
				}
			}))
			defer api.Close()
			var stdout bytes.Buffer
			c := newCLI(&stdout, ioDiscard{})
			c.baseURL = api.URL
			args := []string{"contextlattice_search", "--query", "travel mileage", "--mode", "deep", "--project", "studio", "--raw"}
			if tc.wait {
				args = append(args, "--wait", "--timeout", "1")
			}
			if err := c.run(args); err != nil {
				t.Fatal(err)
			}
			var out map[string]any
			if err := json.Unmarshal(stdout.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
			if out["project"] != "studio" || requests.Load() != 1 || (polls.Load() == 1) != tc.wait || polls.Load() > 1 {
				t.Fatal("scope or call count", out)
			}
			if !reflect.DeepEqual(asList(asMap(out["initial_response"])["warnings"]), []any{"notice"}) || len(asList(out["warnings"])) != tc.count {
				t.Fatal("warnings changed", out)
			}
			if !tc.wait {
				if _, exists := out["wait"]; exists {
					t.Error("wait was not requested")
				}
			} else {
				receipt := asMap(out["wait"])
				if receipt["status"] != tc.status || (receipt["results_from"] == "final") != (tc.status == "completed") {
					t.Fatal("receipt", receipt)
				}
				if tc.status != "completed" && asMap(out["lifecycle"])["status"] != "partial" {
					t.Fatal("wrong sources for the rows", out)
				}
			}
			rows := asList(out["results"])
			if tc.want == "" {
				if len(rows) != 0 {
					t.Fatal("old rows survived an explicit empty result")
				}
			} else if len(rows) != 1 || asMap(rows[0])["file"] != tc.want {
				t.Fatal("wrong result", rows)
			}
		})
	}
}

func TestSearchWaitStopsAtDeadlineWithPartialEvidence(t *testing.T) {
	var polls atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		polls.Add(1)
		_, _ = w.Write([]byte(`{"status":"running"}`))
	}))
	defer api.Close()
	c := newCLI(&bytes.Buffer{}, ioDiscard{})
	c.baseURL = api.URL
	out := lifecycleSearchOutput("travel", "balanced", "studio", map[string]any{"results": []any{"early"}, "poll_url": "/progress"})
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	start := time.Now()
	c.waitForSearchContinuation(ctx, out)
	if time.Since(start) > time.Second || polls.Load() > 1 || asMap(out["wait"])["status"] != "timed_out" || !reflect.DeepEqual(out["results"], []any{"early"}) {
		t.Fatal("did not preserve partial rows at deadline", out)
	}
}
