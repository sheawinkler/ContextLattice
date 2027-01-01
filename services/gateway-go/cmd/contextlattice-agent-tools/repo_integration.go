package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	integrationBegin           = "<!-- >>> contextlattice-agent-integration >>>"
	integrationEnd             = "<!-- <<< contextlattice-agent-integration <<< -->"
	profileHeading             = "Agent profiles for this repo:"
	defaultInstructionProfiles = "codex,claude-code,opencode,hermes-agent,hermes-ultra,omp,mercury-agent,pi,droid"
)

type integrationFile struct {
	path    string
	agents  []string
	info    os.FileInfo
	text    string
	block   string
	project string
}

func validRepoProject(value string) bool {
	return len(value) > 0 && len(value) <= 120 && utf8.ValidString(value) &&
		strings.TrimSpace(value) == value && strings.IndexFunc(value, unicode.IsControl) < 0 &&
		!strings.ContainsAny(value, "/\\`") && !strings.Contains(value, "::") &&
		!strings.HasPrefix(value, "-") && value != "." && value != ".." &&
		!strings.EqualFold(value, "all") && !strings.EqualFold(value, "__all__")
}

// Accept the single-quoted Go form and the simple unquoted words emitted by
// shlex.quote. Instruction text is never executed or passed to a shell.
func integrationProject(block string) (string, error) {
	var project string
	for _, action := range []string{"bootstrap", "context-pack"} {
		prefix := "contextlattice_agent_adapter " + action + " --agent <profile> --project "
		count := 0
		for _, line := range strings.Split(block, "\n") {
			line = strings.TrimSpace(line)
			if !strings.HasPrefix(line, prefix) || !strings.HasSuffix(line, " --pretty") {
				continue
			}
			count++
			word := strings.TrimSuffix(strings.TrimPrefix(line, prefix), " --pretty")
			parsed := word
			if len(word) >= 2 && word[0] == '\'' && word[len(word)-1] == '\'' {
				parsed = strings.ReplaceAll(word[1:len(word)-1], "'\"'\"'", "'")
				if shellQuote(parsed) != word {
					return "", errors.New("project_quote_invalid")
				}
			} else if strings.Trim(word, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_@%+=:,.-") != "" {
				return "", errors.New("project_quote_invalid")
			}
			if !validRepoProject(parsed) {
				return "", errors.New("project_invalid")
			}
			if project != "" && parsed != project {
				return "", errors.New("project_mismatch")
			}
			project = parsed
		}
		if count != 1 {
			return "", errors.New("project_command_count")
		}
	}
	return project, nil
}

func (f *integrationFile) inspect() error {
	info, err := os.Lstat(f.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("instruction_file_not_regular")
	}
	f.info = info
	data, err := os.ReadFile(f.path)
	if err != nil {
		return err
	}
	f.text = string(data)
	begin, end := strings.Count(f.text, integrationBegin), strings.Count(f.text, integrationEnd)
	if begin == 0 && end == 0 {
		return nil
	}
	if begin != 1 {
		return errors.New("managed_begin_marker_count")
	}
	if end != 1 {
		return errors.New("managed_end_marker_count")
	}
	start, stop := strings.Index(f.text, integrationBegin), strings.Index(f.text, integrationEnd)
	if start > stop {
		return errors.New("managed_markers_reversed")
	}
	f.block = f.text[start : stop+len(integrationEnd)]
	for _, snippet := range []string{"# ContextLattice Agent Integration", "contextlattice_adopt install --pretty", "contextlattice_adopt status --pretty", "contextlattice_checkpoint", "degraded-memory mode"} {
		if !strings.Contains(f.block, snippet) {
			return errors.New("required_snippet_missing")
		}
	}
	if strings.Count(f.block, profileHeading) != 1 || !strings.Contains(strings.ReplaceAll(f.block, "\r\n", "\n"), "\n"+profileHeading+"\n") {
		return errors.New("profile_section_invalid")
	}
	f.project, err = integrationProject(f.block)
	return err
}

func (f integrationFile) hasProfile(agent string) bool {
	_, profiles, found := strings.Cut(f.block, profileHeading)
	if !found {
		return false
	}
	marker := "- " + agentInstructionTargets[agent].label + ": profile `" + agent + "`, agent id `"
	for _, line := range strings.Split(profiles, "\n") {
		if strings.HasPrefix(line, marker) {
			return true
		}
	}
	return false
}

func planIntegration(repo string, agents []string, project string, check bool) ([]integrationFile, string, []map[string]any, []map[string]any) {
	files := []integrationFile{}
	rows, findings := []map[string]any{}, []map[string]any{}
	byFile := map[string][]string{}
	if len(agents) == 0 {
		findings = append(findings, map[string]any{"reason": "empty_agent_selection"})
	}
	if project != "" && !validRepoProject(project) {
		findings = append(findings, map[string]any{"reason": "project_invalid"})
	}
	for _, agent := range uniqueStrings(agents) {
		target, ok := agentInstructionTargets[agent]
		if !ok {
			findings = append(findings, map[string]any{"reason": "unsupported_agent_instruction_target", "agent": agent})
			continue
		}
		byFile[target.file] = append(byFile[target.file], agent)
	}
	for name, profiles := range byFile {
		sort.Strings(profiles)
		files = append(files, integrationFile{path: filepath.Join(repo, name), agents: profiles})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].path < files[j].path })
	for i := range files {
		f := &files[i]
		problems := []map[string]any{}
		fail := func(reason string) { problems = append(problems, map[string]any{"reason": reason, "path": f.path}) }
		if err := f.inspect(); err != nil {
			fail(err.Error())
		} else if check && f.info == nil {
			fail("instruction_file_missing")
		} else if check && f.block == "" {
			fail("managed_begin_marker_count")
		} else {
			if project == "" {
				project = f.project
			}
			if f.project != "" && f.project != project {
				fail("project_mismatch")
			}
			if check {
				for _, agent := range f.agents {
					if !f.hasProfile(agent) {
						problems = append(problems, map[string]any{"reason": "agent_profile_entry_missing", "path": f.path, "agent": agent})
					}
				}
			}
		}
		findings = append(findings, problems...)
		rows = append(rows, map[string]any{"file": filepath.Base(f.path), "path": f.path, "agents": f.agents, "exists": f.info != nil, "project": f.project, "ok": len(problems) == 0, "findings": problems})
	}
	if project == "" && !check {
		project = "contextlattice"
	}
	return files, project, rows, findings
}

func auditRepoIntegration(repo string, agents []string) map[string]any {
	return auditRepoIntegrationForProject(repo, agents, "")
}

func auditRepoIntegrationForProject(repo string, agents []string, expectedProject string) map[string]any {
	_, project, files, findings := planIntegration(repo, agents, expectedProject, true)
	return map[string]any{"ok": len(findings) == 0, "schema_id": "contextlattice_agent_repo_integration_audit.v1",
		"repo": repo, "project": project, "agents": agents, "files": files, "findings": findings}
}

func (f integrationFile) updated(profiles map[string]any, project string) string {
	eol := "\n"
	if strings.Contains(f.text, "\r\n") {
		eol = "\r\n"
	}
	if f.block == "" {
		prefix := f.text
		if prefix != "" {
			if !strings.HasSuffix(prefix, "\n") {
				prefix += eol
			}
			if !strings.HasSuffix(prefix, eol+eol) {
				prefix += eol
			}
		}
		return prefix + strings.ReplaceAll(renderAgentInstructionBlock(f.agents, profiles, project), "\n", eol)
	}
	// Preserve existing entries (including locally chosen IDs), surrounding
	// instructions and spacing. Only insert the missing rows in the managed block.
	var extra strings.Builder
	for _, agent := range f.agents {
		if !f.hasProfile(agent) {
			extra.WriteString(renderInstructionProfile(agent, profiles))
		}
	}
	if extra.Len() == 0 {
		return f.text
	}
	insert := strings.Index(f.text, integrationBegin) + strings.Index(f.block, profileHeading) + len(profileHeading)
	for insert < len(f.text) && (f.text[insert] == '\r' || f.text[insert] == '\n') {
		insert++
	}
	return f.text[:insert] + strings.ReplaceAll(extra.String(), "\n", eol) + f.text[insert:]
}

func (f integrationFile) write(next string) error {
	// Create exclusively. For existing files, compare against the plan before
	// replacing the contents. Never truncate an existing guide in place.
	if f.info == nil {
		if err := os.MkdirAll(filepath.Dir(f.path), 0755); err != nil {
			return err
		}
		out, err := os.OpenFile(f.path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0644)
		if err != nil {
			return err
		}
		_, writeErr := out.WriteString(next)
		closeErr := out.Close()
		return errors.Join(writeErr, closeErr)
	}
	currentFile, err := os.OpenFile(f.path, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	if err = currentFile.Close(); err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(f.path), ".contextlattice-integration-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	mode := f.info.Mode().Perm()
	if _, err = temp.WriteString(next); err == nil {
		err = temp.Chmod(mode)
	}
	if closeErr := temp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	now, err := os.Lstat(f.path)
	if err != nil {
		return err
	}
	if !os.SameFile(now, f.info) || now.Mode() != f.info.Mode() {
		return errors.New("instruction_file_changed")
	}
	current, err := os.ReadFile(f.path)
	if err != nil {
		return err
	}
	if string(current) != f.text {
		return errors.New("instruction_file_changed")
	}
	return os.Rename(temp.Name(), f.path)
}

func renderInstructionProfile(agent string, profiles map[string]any) string {
	profile := asMap(profiles[agent])
	target := agentInstructionTargets[agent]
	agentID := firstString(profile["agent_id"], strings.ReplaceAll(agent, "-", "_")+"_agent")
	topicPath := firstString(profile["topic_path"], "runbooks/"+agent+"-integration")
	return fmt.Sprintf("- %s: profile `%s`, agent id `%s`, topic `%s`.\n", target.label, agent, agentID, topicPath)
}

func renderAgentInstructionBlock(agents []string, profiles map[string]any, project string) string {
	sort.Strings(agents)
	var b strings.Builder
	b.WriteString(integrationBegin + "\n")
	b.WriteString("# ContextLattice Agent Integration\n\n")
	b.WriteString("Use ContextLattice as the local memory and context layer for non-trivial work in this repo.\n\n")
	b.WriteString("Install or repair once per machine:\n\n")
	b.WriteString("```bash\n")
	b.WriteString("contextlattice_adopt install --pretty\n")
	b.WriteString("contextlattice_adopt status --pretty\n")
	b.WriteString("```\n\n")
	b.WriteString(profileHeading + "\n\n")
	for _, agent := range agents {
		b.WriteString(renderInstructionProfile(agent, profiles))
	}
	b.WriteString("\nBefore planning or coding, run a scoped bootstrap/context pack when CLI tools are available. Replace <profile> with your profile from the list above.\n\n")
	b.WriteString("```bash\n")
	b.WriteString(fmt.Sprintf("contextlattice_agent_adapter bootstrap --agent <profile> --project %s --pretty\n", shellQuote(project)))
	b.WriteString(fmt.Sprintf("contextlattice_agent_adapter context-pack --agent <profile> --project %s --pretty\n", shellQuote(project)))
	b.WriteString("```\n\n")
	b.WriteString("During long work, checkpoint decisions or blockers with `contextlattice_checkpoint` or `contextlattice_agent_adapter checkpoint`.\n")
	b.WriteString("For compaction or handoff, write a concise handoff. Post-compaction readback is bounded and opportunistic; do not paste large readbacks into the prompt unless the previous state is actually needed.\n")
	b.WriteString("If CLI tools are unavailable, use HTTP against `http://127.0.0.1:8075`: `POST /v1/agents/preflight`, `POST /memory/context-pack`, and `POST /memory/write`.\n")
	b.WriteString("If memory is unreachable or degraded, continue from local evidence and state `degraded-memory mode` explicitly.\n")
	b.WriteString(integrationEnd + "\n")
	return b.String()
}
