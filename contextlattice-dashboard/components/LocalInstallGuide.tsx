"use client";

import { useRef, useState } from "react";
import "./install-guide.css";

const repo = "https://github.com/sheawinkler/ContextLattice";
const profiles = [
  ["codex", "Codex"], ["claude-code", "Claude Code"], ["opencode", "OpenCode"],
  ["hermes-agent", "Hermes"], ["hermes-ultra", "Hermes Ultra"], ["omp", "OMP"],
  ["mercury-agent", "Mercury"], ["pi", "Pi"], ["droid", "Droid"],
] as const;

export function CopyStep({ label, command }: { label: string; command: string }) {
  const text = useRef<HTMLElement>(null);
  const [result, setResult] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setResult("Copied");
    } catch {
      if (!text.current) return;
      text.current.focus();
      const range = document.createRange();
      range.selectNodeContents(text.current);
      const selected = window.getSelection();
      selected?.removeAllRanges();
      selected?.addRange(range);
      setResult("Copy the highlighted text manually.");
    }
  }
  return (
    <div className="install-step">
      <div>
        <span className="cl-label">{label}</span>
        <code ref={text} tabIndex={-1}>{command}</code>
        <span className="install-result" role="status">{result}</span>
      </div>
      <button type="button" className="cl-button cl-button--secondary" aria-label={"Copy " + label} onClick={copy}>
        {result === "Copied" ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function LocalInstallGuide({ embedded = false }: { embedded?: boolean }) {
  const Title = embedded ? "h2" : "h1";
  const [profile, setProfile] = useState("");
  const [projectName, setProjectName] = useState("");
  const project = projectName.trim();
  const valid = /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*$/u.test(project) &&
    !/^(all|__all__)$/i.test(project) && new TextEncoder().encode(project).length <= 120;
  const ready = valid && profile;
  const suffix = " --repo . --agents " + profile + " --project '" + project + "'";
  const integration = "contextlattice_adopt integrate" + suffix;
  const doctor = "contextlattice_doctor" + suffix + " --pretty";
  const prompt = "Set up ContextLattice from " + repo + " using the README quickstart. " +
    "Reuse an existing checkout and preserve local configuration. Check the runtime before changing the target repository. " +
    (ready ? "In the target repository, preview " + integration + " --dry-run --pretty. " +
      "Stop if a managed integration already exists, the project is unclear, or the preview reports problems. " +
      "Otherwise run " + integration + " --pretty. Preserve existing instructions. Verify with " +
      integration + " --check --pretty and " + doctor + ". " : "Stop after the local health check. ") +
    "Do not install any agent. Report the commands and observed results.";

  return (
    <div className="install-stack">
      <header className="install-head">
        <p className="cl-kicker">Local edition</p>
        <Title>Install ContextLattice</Title>
        <p>Run project memory on your machine. You can start with a single decision and check it from another session.</p>
        <div className="install-actions">
          <a className="cl-button" href="https://contextlattice.io/installation.html">Get an installer</a>
          <a className="cl-button cl-button--secondary" href="/setup">Try a handoff</a>
        </div>
        <p className="install-note">The installer guide covers macOS, Linux and Windows. Check its preview and signing notes before installing.</p>
      </header>

      <section className="cl-panel install-stack">
        <p className="cl-kicker">01 / Local runtime</p>
        <h2>Check your installation</h2>
        <p>If you already have a running copy, go straight to the health check.</p>
        <details>
          <summary>Build from source</summary>
          <div className="install-stack">
            <p>For a new checkout, use Git, Compose v2, GNU Make, jq, ripgrep, Python 3 and curl. Run one command at a time. Stop if a step fails.</p>
            <CopyStep label="Clone" command="git clone https://github.com/sheawinkler/ContextLattice.git" />
            <CopyStep label="Open the checkout" command="cd ContextLattice" />
            <CopyStep label="Keep existing configuration" command="test -e .env || cp .env.example .env" />
            <CopyStep label="Launch" command="gmake quickstart" />
            <a className="install-link" href={repo + "#quickstart"}>Read the source quickstart</a>
          </div>
        </details>
        <CopyStep label="Health check" command="curl -fsS http://127.0.0.1:8075/health | jq" />
        <CopyStep label="Find existing profiles" command="contextlattice_adopt status --pretty" />
      </section>

      <section className="cl-panel install-stack">
        <p className="cl-kicker">02 / Agent access</p>
        <h2>Connect one agent</h2>
        <p>Open the project you want the agent to remember. Integration writes managed instructions there.
          It does not install third-party agent harness binaries.</p>
        <label htmlFor="install-project">Project name</label>
        <input id="install-project" aria-describedby="install-project-note" autoComplete="off" spellCheck={false}
          placeholder="e.g. project-atlas" value={projectName} onChange={event => setProjectName(event.target.value)}
          aria-invalid={!!project && !valid} />
        <p className="install-note" id="install-project-note" role="status">
          {project && !valid ? "Use one project name up to 120 bytes. Start with a letter, number or underscore. Spaces, dots and hyphens are also supported. Choose a name other than all or __all__." :
            "Use the same name when you save and recall this project’s decisions. This field stays in this tab."}
        </p>
        <label htmlFor="install-profile">Choose an installed agent</label>
        <select id="install-profile" value={profile} onChange={event => setProfile(event.target.value)}>
          <option value="">Select a profile</option>
          {profiles.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        {ready && (
          <div className="install-stack" key={suffix}>
            <p role="status">Run these inside your target repository. Preview first. If the file already has a
              ContextLattice integration, review it before making changes. Older versions may replace other profiles.</p>
            <CopyStep label="Preview integration" command={integration + " --dry-run --pretty"} />
            <CopyStep label="Integrate" command={integration + " --pretty"} />
            <CopyStep label="Check integration" command={integration + " --check --pretty"} />
            <CopyStep label="Check local setup" command={doctor} />
          </div>
        )}
        <details>
          <summary>Give these steps to your agent</summary>
          <CopyStep key={ready ? suffix : "local"} label="Setup instructions" command={prompt} />
        </details>
        <a className="install-link" href={repo + "/tree/main/integrations/agent-plugin"}>Explore native recall plugins</a>
      </section>
    </div>
  );
}

export function LocalDownloads() {
  return <div className="cl-page install-guide"><LocalInstallGuide /></div>;
}
