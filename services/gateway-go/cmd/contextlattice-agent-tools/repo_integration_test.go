package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func runRepoIntegration(t *testing.T, repo string, ok bool, args ...string) map[string]any {
	t.Helper()
	var out bytes.Buffer
	c := newCLI(&out, ioDiscard{})
	err := c.run(append([]string{"contextlattice_adopt", "integrate", "--repo", repo}, args...))
	if (err == nil) != ok {
		t.Fatalf("integrate %v: %v, %s", args, err, out.String())
	}
	var result map[string]any
	if out.Len() > 0 {
		if err := json.Unmarshal(out.Bytes(), &result); err != nil || result["ok"] != ok {
			t.Fatalf("invalid integration report %s", out.String())
		}
	}
	return result
}

func TestRepoIntegrationCombinesProfilesAndScopesChecks(t *testing.T) {
	for _, example := range []struct{ first, second, file, project string }{
		{"codex", "omp", "AGENTS.md", "project-01"},
		{"opencode", "codex", "AGENTS.md", "Alice's café"},
		{"hermes-agent", "hermes-ultra", "HERMES.md", "新项目 3"},
	} {
		t.Run(example.first, func(t *testing.T) {
			repo := t.TempDir()
			file := filepath.Join(repo, example.file)
			read := func() string {
				t.Helper()
				v, err := os.ReadFile(file)
				if err != nil {
					t.Fatal(err)
				}
				return string(v)
			}
			prefix := "Existing team instructions.\r\n\r\n\r\n"
			if err := os.WriteFile(file, []byte(prefix), 0600); err != nil {
				t.Fatal(err)
			}
			original, err := os.Stat(file)
			if err != nil {
				t.Fatal(err)
			}
			args := []string{"--agents", example.first, "--project", example.project}
			runRepoIntegration(t, repo, true, append(args, "--dry-run")...)
			if read() != prefix {
				t.Fatal("preview wrote instructions")
			}
			runRepoIntegration(t, repo, true, args...)
			first := read()
			if !strings.HasPrefix(first, prefix) || strings.Contains(strings.ReplaceAll(first, "\r\n", ""), "\n") {
				t.Fatal("existing prefix or line endings changed")
			}
			runRepoIntegration(t, repo, true, args...)
			if read() != first {
				t.Fatal("second invocation modified the file")
			}
			runRepoIntegration(t, repo, false, "--agents", example.first, "--project", "other", "--check")
			runRepoIntegration(t, repo, false, "--agents", example.second, "--project", "other")
			if read() != first {
				t.Fatal("a different project replaced the first one")
			}
			extra := strings.Replace(first, "Before planning", "Retain my comment.\r\nBefore planning", 1) + "Afterword\r\n"
			if err := os.WriteFile(file, []byte(extra), 0600); err != nil {
				t.Fatal(err)
			}
			result := runRepoIntegration(t, repo, true, "--agents", example.second+","+example.second)
			if result["project"] != example.project {
				t.Fatalf("wrong inferred scope: %v", result["project"])
			}
			merged := read()
			for _, phrase := range []string{prefix, "Retain my comment.", "Afterword\r\n", "profile `" + example.first + "`", "profile `" + example.second + "`"} {
				if strings.Count(merged, phrase) != 1 {
					t.Fatalf("did not preserve exactly one %q", phrase)
				}
			}
			info, err := os.Stat(file)
			if err != nil || info.Mode().Perm() != original.Mode().Perm() {
				t.Fatal("instruction file mode changed")
			}
			for _, tail := range [][]string{nil, {"--project", example.project}} {
				runRepoIntegration(t, repo, true, append([]string{"--agents", example.first + "," + example.second, "--check"}, tail...)...)
			}
			if read() != merged {
				t.Fatal("check modified the file")
			}
		})
	}
}

func TestRepoIntegrationRejectsPartialStatesBeforeWriting(t *testing.T) {
	repo := t.TempDir()
	first := filepath.Join(repo, "AGENTS.md")
	other := filepath.Join(repo, "PI.md")
	block := renderAgentInstructionBlock([]string{"pi"}, nil, "atlas")
	// A profile or command elsewhere in the file cannot repair a malformed block.
	for name, raw := range map[string]string{
		"interrupted": integrationBegin + "\nDraft\n",
		"reversed":    integrationEnd + "\n" + integrationBegin,
		"duplicate":   block + "\n" + block,
		"conflicting": strings.Replace(block, "'atlas'", "'another'", 1),
		"external":    strings.Replace(block, "contextlattice_checkpoint", "missing", 1) + "contextlattice_checkpoint\n",
		"heading":     strings.Replace(block, profileHeading, "custom", 1),
	} {
		t.Run(name, func(t *testing.T) {
			if err := os.WriteFile(other, []byte(raw), 0600); err != nil {
				t.Fatal(err)
			}
			for _, tail := range [][]string{{"--check"}, {"--dry-run"}, nil} {
				report := runRepoIntegration(t, repo, false, append([]string{"--agents", "codex,pi", "--project", "atlas"}, tail...)...)
				if len(report["findings"].([]any)) == 0 {
					t.Fatal("conflict was silent")
				}
				if _, err := os.Stat(first); !os.IsNotExist(err) {
					t.Fatal("partial edit to valid target")
				}
				got, err := os.ReadFile(other)
				if err != nil || string(got) != raw {
					t.Fatal("unrecognized instructions overwritten")
				}
			}
		})
	}
}

func TestRepoIntegrationHonorsPreviousPythonBlocksAndExplicitSelections(t *testing.T) {
	repo := t.TempDir()
	file := filepath.Join(repo, "AGENTS.md")
	raw := strings.ReplaceAll(renderAgentInstructionBlock([]string{"codex"}, nil, "atlas"), "'atlas'", "atlas")
	raw = "profile `omp`\n" + raw
	if err := os.WriteFile(file, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	runRepoIntegration(t, repo, true, "--agents", "codex", "--project", "atlas", "--check")
	runRepoIntegration(t, repo, false, "--agents", "omp", "--check")
	for _, args := range [][]string{
		{"--agents="}, {"--agents", ","}, {"--agents", "codex,unknown"}, {"--project="}, {"--project", "all"},
		{"--project", "two\nlines"}, {"--project", "../other"}, {"--project", strings.Repeat("旅", 41)},
		{"--agents", "codex", "--chek"}, {"--repo="}, {"--agent", "unknown"},
	} {
		runRepoIntegration(t, repo, false, args...)
	}
	if got, err := os.ReadFile(file); err != nil || string(got) != raw {
		t.Fatal("invalid argument changed instructions")
	}
	runRepoIntegration(t, repo, true, "--agents", "codex,omp,pi")
	runRepoIntegration(t, repo, true, "--agents", "codex,omp,pi", "--project", "atlas", "--check")
}

func TestRepoIntegrationConcurrentAndDuplicateEdits(t *testing.T) {
	repo := t.TempDir()
	file := filepath.Join(repo, "AGENTS.md")
	plan, _, _, problems := planIntegration(repo, []string{"codex"}, "atlas", false)
	if len(plan) != 1 || len(problems) > 0 {
		t.Fatal(problems)
	}
	if err := os.WriteFile(file, []byte("other user's text"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := plan[0].write("changed"); err == nil {
		t.Fatal("replaced concurrently created file")
	}
	plan, _, _, problems = planIntegration(repo, []string{"codex"}, "atlas", false)
	if len(problems) > 0 {
		t.Fatal(problems)
	}
	if err := os.WriteFile(file, []byte("new text"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := plan[0].write("changed"); err == nil {
		t.Fatal("lost concurrent edit")
	}
	if got, err := os.ReadFile(file); err != nil || string(got) != "new text" {
		t.Fatal("concurrent edit changed")
	}
	entries, err := os.ReadDir(repo)
	if err != nil || len(entries) != 1 {
		t.Fatalf("unexpected temporary files %v", entries)
	}
}
