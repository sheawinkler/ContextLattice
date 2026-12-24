"use client";

import { useEffect, useState } from "react";
import { formatCompact } from "@/lib/dashboardMetrics";

type Node = { id: string; path: string; project: string; label: string; eventCount: number };
type Snapshot = { project: string; nodes: Node[] };
type Props = {
  selectedProject: string;
  setSelectedProject: (name: string) => void;
  onSnapshot: (snapshot: Snapshot) => void;
  onUnavailable: (failed: boolean) => void;
};

export function TopicBranches({ selectedProject, setSelectedProject, onSnapshot, onUnavailable }: Props) {
  const [nodes, setNodes] = useState<Node[] | null>(null);
  const [path, setPath] = useState("");
  const workspace = selectedProject === "__all__";

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      if (document.hidden || controller.signal.aborted) return;
      try {
        const params = new URLSearchParams({ project: selectedProject, depth: "5", limit: "1200" });
        const response = await fetch("/api/telemetry/mindmap?" + params, {
          cache: "no-store", signal: controller.signal,
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || data?.error || data?.project !== selectedProject ||
            !Array.isArray(data.nodes) || data.nodes.some((row: Node) =>
              !row || typeof row.path !== "string" || (!workspace && row.project !== selectedProject))) {
          onUnavailable(true);
          return;
        }
        onSnapshot(data);
        setNodes(data.nodes);
        setPath((old) => data.nodes.some((node: Node) => node.path === old) ? old : "");
        timer = window.setTimeout(refresh, 60_000);
      } catch {
        if (!controller.signal.aborted) onUnavailable(true);
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [selectedProject, workspace, onSnapshot, onUnavailable]);

  if (nodes === null) return <p className="cl-empty">Loading branches…</p>;
  const children = nodes.filter((node) => {
    if (workspace) return !node.path && node.project && node.project !== "__workspace__";
    return node.path && node.path.slice(0, Math.max(0, node.path.lastIndexOf("/"))) === path;
  }).sort((a, b) => b.eventCount - a.eventCount);
  const peak = Math.max(1, ...children.map((node) => node.eventCount));
  const parent = path.split("/").slice(0, -1).join("/");
  return (
    <div className="cl-topic-list" data-testid="topic-branches">
      {path && <button className="cl-button" type="button" onClick={() => setPath(parent)}>
        Back to {parent || selectedProject}
      </button>}
      <strong aria-live="polite">{workspace ? "All projects" : path || selectedProject}</strong>
      {children.slice(0, 12).map((row) => (
        <button type="button" className="cl-project-button" key={row.id}
          onClick={() => workspace ? setSelectedProject(row.project) : setPath(row.path)}>
          <span>{workspace ? row.project : row.label || row.path}</span>
          <meter min={0} max={peak} value={row.eventCount} aria-label="Activity relative to the busiest branch" />
          <span>{formatCompact(row.eventCount)} events</span>
        </button>
      ))}
      {children.length > 12 && <p>Showing the 12 busiest of {children.length} branches.</p>}
      {!children.length && <p className="cl-empty">No deeper branches returned.</p>}
    </div>
  );
}
