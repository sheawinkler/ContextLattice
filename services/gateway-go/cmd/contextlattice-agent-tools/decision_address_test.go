package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"testing"
)

type addressOfflineTransport struct{ t *testing.T }

func (tr addressOfflineTransport) RoundTrip(*http.Request) (*http.Response, error) {
	tr.t.Fatal("decision address attempted a request")
	return nil, errors.New("offline")
}

func runAddressCommand(t *testing.T, args ...string) (string, error) {
	t.Helper()
	var output bytes.Buffer
	c := newCLI(&output, &output)
	c.client = &http.Client{Transport: addressOfflineTransport{t}}
	before := os.Getenv(namedDecisionEnv)
	err := c.run(append([]string{"contextlattice", "decision-address"}, args...))
	if os.Getenv(namedDecisionEnv) != before {
		t.Fatal("host setting changed")
	}
	return output.String(), err
}

func TestDecisionAddressRoundTrip(t *testing.T) {
	t.Setenv("CONTEXTLATTICE_CLI_OUTPUT", "pretty")
	t.Setenv(namedDecisionEnv, "existing.host.setting")
	args := []string{"--decision-id=vote:42", "--project", "sample-2", "--topic-path", "ship/review", "--agent-id", "qa:owner"}
	for _, tc := range []struct {
		options []string
		scope   string
	}{
		{[]string{"--scope", "Preview/a.2"}, "Preview/a.2"},
		{[]string{"--default-scope"}, ""},
	} {
		opts := append(append([]string{}, args...), tc.options...)
		raw, err := runAddressCommand(t, append([]string{"make"}, opts...)...)
		if err != nil {
			t.Fatal(err)
		}
		var row map[string]string
		if json.Unmarshal([]byte(raw), &row) != nil || len(row) != 5 || row["scope"] != tc.scope || row["project"] != "sample-2" || row["topic_path"] != "ship/review" || row["decision_id"] != "vote:42" || row["agent_id"] != "qa:owner" {
			t.Fatal("wrong object")
		}
		t.Setenv(namedDecisionEnv, raw)
		check, err := runAddressCommand(t, append([]string{"check"}, opts...)...)
		var state struct {
			OK     bool
			Status string
		}
		if err != nil || json.Unmarshal([]byte(check), &state) != nil || !state.OK || state.Status != "match" {
			t.Fatal("address did not match")
		}
		if strings.Contains(check, "vote:42") {
			t.Fatal("check printed an identifier")
		}
		p := parsedArgs{values: map[string]string{"project": "sample-2", "topic_path": "ship/review", "decision_scope": tc.scope, "agent_id": "qa:owner"}}
		pin := selectedNamedDecision(p, "sample-2")
		if pin == nil || pin.id != "vote:42" {
			t.Fatal("host and check parsers disagree")
		}
		p.values["topic_path"] = "ship"
		if selectedNamedDecision(p, "sample-2") != nil {
			t.Fatal("parent topic selected a child")
		}
	}
}

func TestDecisionAddressDiagnostic(t *testing.T) {
	t.Setenv("CONTEXTLATTICE_CLI_OUTPUT", "compact")
	args := []string{"check", "--project", "scope-guard", "--topic-path", "a/b", "--decision-id", "hidden", "--agent-id=reviewer", "--default-scope"}
	raw := `{"project":"scope-guard","topic_path":"a/b","decision_id":"hidden","agent_id":"reviewer","scope":""}`
	for _, tc := range []struct{ env, state string }{
		{"", "not_set"},
		{raw, "match"},
		{strings.Replace(raw, "hidden", "other-value", 1), "different"},
		{strings.Replace(raw, "a/b", "a", 1), "different"},
		{strings.Replace(raw, `"scope":""`, `"scope":"mobile"`, 1), "different"},
		{strings.Replace(raw, `"scope":""`, `"scope":null`, 1), "invalid"},
		{strings.Replace(raw, `,"scope":""`, "", 1), "invalid"},
		{strings.Replace(raw, `"scope":""`, `"scope":"","sco\u0070e":""`, 1), "invalid"},
		{strings.Replace(raw, "{", `{"other":"private-note",`, 1), "invalid"},
		{strings.Repeat(" ", 1024) + raw, "invalid"},
		{raw + raw, "invalid"},
		{strings.Replace(raw, "scope-guard", "Scope-guard", 1), "invalid"},
		{strings.Replace(raw, "reviewer", "operator", 1), "different"},
		{strings.Replace(raw, "reviewer", "@missing", 1), "invalid"},
	} {
		t.Setenv(namedDecisionEnv, tc.env)
		data, err := runAddressCommand(t, args...)
		var obj map[string]any
		if json.Unmarshal([]byte(data), &obj) != nil || len(obj) != 5 || obj["status"] != tc.state || obj["ok"] != (tc.state == "match") || obj["schema_id"] != "decision_address_check.v1" || obj["decision_read"] != false || obj["authority_checked"] != false {
			t.Fatalf("unexpected %s response", tc.state)
		}
		if tc.state == "match" && err != nil || tc.state != "match" && !errors.Is(err, errCLIReportedFailure) {
			t.Fatal("unexpected diagnostic exit")
		}
	}
}

func TestDecisionAddressRequiresIndependentArguments(t *testing.T) {
	t.Setenv("CONTEXTLATTICE_PROJECT", "sample")
	t.Setenv("CONTEXTLATTICE_ACTIVE_TOPIC_PATH", "a/b")
	t.Setenv("CONTEXTLATTICE_AGENT_ID", "reviewer")
	t.Setenv("CONTEXTLATTICE_CLI_OUTPUT", "compact")
	base := "make --project sample --topic-path a/b --decision-id one --agent-id reviewer"
	for _, args := range []string{
		base, base + " --scope=", base + " --default-scope --scope a",
		base + " --default-scope --project sample",
		base + " --scope=a --scope=a",
		base + " --scope=a --pretty --pretty",
		base + " --scope a --base-url other",
		base + " --scope b --decision-id other",
		base + " --scope ../other", base + " --scope " + strings.Repeat("a", 121),
		strings.Replace(base, " --project sample", "", 1) + " --default-scope",
		strings.Replace(base, " --topic-path a/b", "", 1) + " --default-scope",
		strings.Replace(base, " a/b", " a//b", 1) + " --default-scope",
		strings.Replace(base, " one", " one?x", 1) + " --default-scope",
		strings.Replace(base, " sample", " Sample", 1) + " --default-scope",
		strings.Replace(base, " --agent-id reviewer", "", 1) + " --default-scope",
	} {
		raw, err := runAddressCommand(t, strings.Fields(args)...)
		if err == nil || raw != "" || strings.Contains(err.Error(), "other") {
			t.Fatalf("unexpected output for %q", args)
		}
	}
}
