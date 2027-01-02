"use client";

import { useEffect, useMemo, useState } from "react";
import { asArray, asRecord, formatCompact, formatTimestamp, toInt, toText } from "@/lib/dashboardMetrics";
import { TopicBranches } from "@/components/TopicBranches";
import { consoleDestination, readTopicSelection, topicDestination } from "@/lib/topicSelection";
import { topicIssue } from "@/lib/packetQuestion";

type TopicTree = {
  id: string;
  label: string;
  path: string;
  eventCount: number;
  recentEventCount: number;
  uniqueAgents: number;
  uniqueSessions: number;
  children: TopicTree[];
};

function buildProjectTree(nodes: any[], project: string): TopicTree[] {
  const map = new Map<string, TopicTree>();
  const roots: TopicTree[] = [];
  const rows = nodes
    .map(asRecord)
    .filter((node) => toText(node.project) === project && toText(node.path))
    .sort((a, b) => toText(a.path).split("/").length - toText(b.path).split("/").length || toText(a.path).localeCompare(toText(b.path)));

  for (const row of rows) {
    const path = toText(row.path);
    const label = toText(row.label) || path.split("/").at(-1) || path;
    map.set(path, {
      id: toText(row.id) || `${project}:${path}`,
      label,
      path,
      eventCount: toInt(row.eventCount),
      recentEventCount: toInt(row.recentEventCount),
      uniqueAgents: toInt(row.uniqueAgentCount),
      uniqueSessions: toInt(row.uniqueSessionCount),
      children: [],
    });
  }

  for (const item of map.values()) {
    const parentPath = item.path.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/")) : "";
    const parent = parentPath ? map.get(parentPath) : null;
    if (parent) parent.children.push(item);
    else roots.push(item);
  }

  const sortTree = (items: TopicTree[]) => {
    items.sort((a, b) => b.eventCount - a.eventCount || a.label.localeCompare(b.label));
    items.forEach((item) => sortTree(item.children));
  };
  sortTree(roots);
  return roots;
}

function TreeBranch({ node, project, depth = 1 }: { node: TopicTree; project: string; depth?: number }) {
  const open = depth <= 2;
  return (
    <details className="cl-tree-branch" open={open}>
      <summary>
        <span className="cl-tree-label">{node.label}</span>
        <span className="cl-tree-path">{node.path}</span>
        <span className="cl-tree-count">{formatCompact(node.eventCount)}</span>
      </summary>
      <div className="cl-tree-meta">
        <span>{formatCompact(node.recentEventCount)} recent</span>
        <span>{formatCompact(node.uniqueAgents)} agents</span>
        <span>{formatCompact(node.uniqueSessions)} sessions</span>
        {!topicIssue(node.path) && (
          <button type="button" className="cl-ask-topic" aria-label={"Ask about this topic · " + node.path}
            onClick={() => window.location.assign(consoleDestination(project, node.path))}>
            Ask about this topic →
          </button>
        )}
      </div>
      {node.children.length ? (
        <div className="cl-tree-children">
          {node.children.map((child) => <TreeBranch key={child.id} project={project} node={child} depth={depth + 1} />)}
        </div>
      ) : null}
    </details>
  );
}

export function TopicHierarchyConsole() {
  const [directory, setDirectory] = useState<any | null>(null);
  const [mindmap, setMindmap] = useState<any | null>(null);
  const [visit, setVisit] = useState(0);
  const [selection, setSelection] = useState<string | null>("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const restore = () => {
      setMindmap(null);
      setSelection(readTopicSelection());
    };
    const visibility = () => {
      setVisit((previous) => document.hidden ? 0 : previous + 1);
      setDirectory(null);
      restore();
    };
    visibility();
    window.addEventListener("hashchange", restore);
    const show = (event: PageTransitionEvent) => { if (event.persisted) visibility(); };
    window.addEventListener("pageshow", show);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("hashchange", restore);
      window.removeEventListener("pageshow", show);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  useEffect(() => {
    if (!visit) return;
    const controller = new AbortController();
    setFailed(false);
    fetch("/api/telemetry/mindmap?project=__all__&depth=5&limit=1200", {
      cache: "no-store", signal: controller.signal,
    }).then(async (response) => {
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || data?.error || data?.project !== "__all__" || !Array.isArray(data.projects)) {
        setFailed(true);
        return;
      }
      setDirectory(data.projects.filter((row: { project?: unknown } | null) =>
        typeof row?.project === "string" && row.project.trim() && !/^(all|__all__)$/i.test(row.project.trim())));
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [visit]);

  function choose(project: string) {
    if (project === selection) return;
    setMindmap(null);
    setSelection(project);
    window.history.replaceState(window.history.state, "", topicDestination(project));
  }

  const ready = visit > 0 && !failed && directory !== null;
  const available = ready && selection && mindmap?.project === selection ? mindmap : null;
  const projects = ready ? asArray(directory).map(asRecord) : [];
  const workspace = ready && selection === "__all__";
  const activeProject = !workspace && selection && projects.some((row) => row.project === selection) ? selection : "";
  const unavailable = ready && !workspace && selection !== "" && !activeProject;
  const tree = useMemo(() => activeProject
    ? buildProjectTree(asArray(asRecord(available).nodes), activeProject) : [], [available, activeProject]);
  const summary = asRecord(asRecord(available).summary);
  const belongs = (row: Record<string, unknown>) => workspace || (activeProject && row.project === activeProject);
  const topPaths = asArray(asRecord(available).topPaths).map(asRecord).filter(belongs).slice(0, 8);
  const stalePaths = asArray(asRecord(available).stalePaths).map(asRecord).filter(belongs).slice(0, 6);

  return (
    <div className="cl-page cl-topic-visual-page cl-topic-page">
      <section className="cl-hero cl-hero--compact">
        <div className="cl-hero-copy">
          <p className="cl-kicker">Topics // memory shape</p>
          <h2>Projects, branches, and the places your agents keep returning to.</h2>
          <p>
            This is the lattice as a hierarchy: project roots, topic trunks, subtopics, active leaves,
            and the heat they carry across agents and sessions.
          </p>
        </div>
        <div className="cl-overview-stamp">
          <span>rollup nodes</span>
          <strong>{formatCompact(toInt(summary.totalNodes))}</strong>
          <small>{formatTimestamp(asRecord(available).capturedAt)}</small>
        </div>
      </section>

      <section className="cl-topic-layout">
        <aside className="cl-panel cl-project-rail">
          <p className="cl-kicker">projects</p>
          <div className="cl-project-list">
            {projects.length > 0 && (
              <button type="button" className="cl-project-button" aria-pressed={workspace}
                onClick={() => choose("__all__")}>All projects</button>
            )}
            {projects.map((project, index) => {
              const name = toText(project.project);
              return (
                <button
                  key={`${name || "workspace"}:${index}`}
                  className={`cl-project-button ${name === activeProject ? "cl-project-button--active" : ""}`}
                  type="button"
                  aria-pressed={name === activeProject}
                  onClick={() => choose(name)}
                >
                  <span>{name || "workspace"}</span>
                  <strong>{formatCompact(toInt(project.events))}</strong>
                </button>
              );
            })}
            {ready && !projects.length ? <p className="cl-empty">No project rollups found.</p> : null}
          </div>
        </aside>

        <section className="cl-panel cl-topic-tree-panel">
          <div className="cl-section-head">
            <div>
              <p className="cl-kicker">selected hierarchy</p>
              <h3>{workspace ? "All projects" : activeProject || "Choose a project"}</h3>
              {activeProject && (
                <a className="cl-text-link" href="/console" onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  window.location.assign(consoleDestination(activeProject));
                }}>Ask about this project →</a>
              )}
            </div>
            <span className="cl-badge">{tree.length} roots</span>
          </div>
          <div className="cl-tree">
            {tree.length ? tree.map((node) => <TreeBranch key={node.id} node={node} project={activeProject} />) : (
              failed || unavailable ? (
                <p className="cl-empty" role="alert">This project is unavailable. Check your access or <a href="/mindmap">reopen Topics</a>.</p>
              ) : (
                <p className="cl-empty">{!ready ? "Loading projects…" : activeProject && !available ? "Loading topics…" : workspace
                  ? "Explore the graph below or choose a project to see its hierarchy."
                  : activeProject ? "No topics returned for this project." : "Select a project to view its topics."}</p>
              )
            )}
          </div>
        </section>

        <aside className="cl-panel cl-topic-sidecar">
          <div className="cl-section-head">
            <div>
              <p className="cl-kicker">hot branches</p>
              <h3>Most written</h3>
            </div>
          </div>
          <div className="cl-topic-list">
            {topPaths.map((row, index) => (
              <div className="cl-topic-row" key={`${toText(row.project)}:${toText(row.path)}:${index}`}>
                <span>{workspace ? toText(row.project) + " / " : ""}{toText(row.path) || "root"}</span>
                <strong>{formatCompact(toInt(row.eventCount))}</strong>
              </div>
            ))}
          </div>
          <div className="cl-divider" />
          <p className="cl-kicker">cold branches</p>
          <div className="cl-topic-list">
            {stalePaths.map((row, index) => (
              <div className="cl-topic-row" key={`${toText(row.project)}:${toText(row.path)}:stale:${index}`}>
                <span>{workspace ? toText(row.project) + " / " : ""}{toText(row.path) || "root"}</span>
                <strong>{formatTimestamp(row.latestTimestamp)}</strong>
              </div>
            ))}
            {!stalePaths.length ? <p className="cl-empty">No stale branch data yet.</p> : null}
          </div>
        </aside>
      </section>
      {ready && selection && (activeProject || workspace) && (
        <section className="cl-panel cl-visual-mindmap-panel">
          <div className="cl-section-head">
            <div>
              <p className="cl-kicker">visual graph</p>
              <h3>Explore a branch</h3>
            </div>
            <span className="cl-badge">interactive</span>
          </div>
          <p className="cl-panel-note">
            Choose a branch to see its children and activity. Use the hierarchy above for the full list.
          </p>
          <TopicBranches key={selection} selectedProject={selection} setSelectedProject={choose} onUnavailable={setFailed} onSnapshot={setMindmap} />
        </section>
      )}
    </div>
  );
}
