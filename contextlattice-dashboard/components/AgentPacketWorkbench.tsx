"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { readConsoleSelection } from "@/lib/topicSelection";
import { packetFailure, packetTopicMatches, projectIssue, questionIssue, topicIssue } from "@/lib/packetQuestion";
import { asRecord, toText } from "@/lib/dashboardMetrics";
import { packetCount, packetHandoff, reviewPacket, type Verdict } from "@/lib/packetReview";

type AgentPacketWorkbenchProps = {
  initialPacket?: unknown;
  projects?: string[];
  suggestions?: { project: string; path: string }[];
  directory?: "loading" | "ready" | "unavailable";
  onResultProject?: (project: string) => void;
};

const verdictLabel: Record<Verdict, string> = {
  act: "Review the suggested steps",
  verify: "Check the sources before acting",
  abstain: "Hold this decision",
};

function tokenLabel(value: unknown, signed = false) {
  const n = packetCount(value);
  if (n === null || (!signed && n < 0)) return "Unknown";
  return (signed && n > 0 ? "+" : "") + n.toLocaleString("en-US");
}

export function AgentPacketView({ packet }: { packet: unknown }) {
  const source = asRecord(packet);
  const review = reviewPacket(source);
  const { decision, rows, passages, sources, reasons, actions } = review;
  const handoff = packetHandoff(review);
  const note = useRef<HTMLTextAreaElement>(null);
  const preview = useRef<HTMLDetailsElement>(null);
  const shortcut = useRef<HTMLButtonElement>(null);

  function jumpToPreview() {
    const details = preview.current;
    if (!details) return;
    details.open = true;
    details.querySelector("summary")?.focus({ preventScroll: true });
    details.scrollIntoView({ block: "center" });
  }
  const [copyMessage, setCopyMessage] = useState("");
  const [handoffMessage, setHandoffMessage] = useState("");

  async function copyNote() {
    try {
      await navigator.clipboard.writeText(handoff);
      setHandoffMessage("Handoff copied.");
    } catch {
      note.current?.focus();
      note.current?.select();
      setHandoffMessage("The handoff is selected. Use your device’s Copy command.");
    }
  }

  async function copyCommand(value: string, index: number) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyMessage(`Command ${index + 1} copied.`);
    } catch {
      setCopyMessage(`Select command ${index + 1} above and copy it manually.`);
    }
  }

  return (
    <div className="cl-packet-result" data-testid="agent-packet-result">
      <div className="cl-review-summary" role="status">
        <strong className={`cl-gate cl-gate--${decision}`}>{decision}</strong>
        <div>
          <h3>{verdictLabel[decision]}</h3>
          <p>
            {review.project}{review.topic && <> · {review.topic}</>} · {passages.length < rows.length
              ? <>{passages.length} {passages.length === 1 ? "passage" : "passages"} from {rows.length} matches</>
              : <>{rows.length} {rows.length === 1 ? "excerpt" : "excerpts"}</>} · {sources} distinct {sources === 1 ? "citation" : "citations"}
          </p>
        </div>
      </div>
      {reasons.length > 0 && (
        <div className="cl-review-reasons">
          <p>{reasons[0]}</p>
          {(reasons.length > 1 || review.pending.length > 0) && (
            <details>
              <summary>Why this decision?</summary>
              <ul>
                {reasons.slice(1).map((reason) => <li key={reason}>{reason}</li>)}
                {review.pending.length > 0 && <li>Waiting for {review.pending.join(", ")}. Check again to refresh the evidence.</li>}
              </ul>
            </details>
          )}
        </div>
      )}
      {handoff && (
        <button type="button" className="cl-preview-jump" ref={shortcut} onClick={jumpToPreview}>
          Read the handoff <span aria-hidden="true">↓</span>
        </button>
      )}
      <div className="cl-packet-columns">
        <section className="cl-packet-evidence" aria-label="Source excerpts">
          <h3 className="cl-kicker">Source excerpts</h3>
          {passages.length ? passages.map(({ row, matches }, index) => (
            <article className="cl-packet-evidence-row" key={index}>
              <span aria-hidden="true" className="cl-packet-rank">{String(index + 1).padStart(2, "0")}</span>
              <div>
                <p>{row.text || "No excerpt supplied."}</p>
                {review.topic && row.topic !== review.topic && <small>Topic · {row.topic}</small>}
                <small>{row.citation || "No citation supplied"}</small>
                {row.otherSources.map((source) => <small key={source}>Also supported by {source}</small>)}
                <div className="cl-evidence-meta">
                  {row.temporal && <span>{row.temporal === "evidence_timestamp_only" ? "timestamp only" : row.temporal.replaceAll("_", " ")}</span>}
                  {row.status && <span>{row.status.replaceAll("_", " ")}</span>}
                  {matches.length === 1 && row.relevance !== null && <span>{row.relevance}% word match</span>}
                </div>
                {row.opposition.map((ref, i) => (
                  <p className="cl-source-warning" key={i}>
                    <strong>{ref.historical ? "Earlier opposition" : "Opposing source"}</strong>{" "}
                    {ref.source || "Source unspecified"}
                  </p>
                ))}
                {row.gaps.length > 0 && <p className="cl-source-warning">Missing evidence for {row.gaps.join(", ")}</p>}
                {row.omitted && <p className="cl-source-warning">Some source details were omitted.</p>}
                {matches.length > 1 && (
                  <details className="cl-passage-matches">
                    <summary aria-label={`Review ${matches.length} matches in passage ${index + 1}`}>
                      Review {matches.length} matches
                    </summary>
                    <ol>
                      {matches.map((match) => (
                        <li key={match.rank}>
                          <small>Result {match.rank}{match.relevance !== null && <> · {match.relevance}% word match</>}</small>
                          <p>{match.text}</p>
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </div>
            </article>
          )) : <p className="cl-empty">Check the project name or try a question with fewer terms.</p>}
          {review.omitted !== null && review.omitted > 0 && (
            <p className="cl-panel-note">This response omits {review.omitted} additional {review.omitted === 1 ? "claim" : "claims"}.</p>
          )}
        </section>

        <aside className="cl-packet-actions" aria-label="Review and handoff">
          {handoff && (
            <details className="cl-handoff-note" ref={preview}>
              <summary>Preview handoff</summary>
              <p>Review the question and excerpts. Share only with someone who can access this project.</p>
              <textarea ref={note} aria-label="Handoff text" readOnly value={handoff} rows={8} spellCheck={false} />
              <button type="button" className="cl-button" onClick={copyNote}>Copy handoff</button>
              <span className="cl-panel-note" role="status">{handoffMessage}</span>
              <button type="button" className="cl-preview-jump" onClick={() => {
                shortcut.current?.focus({ preventScroll: true });
                shortcut.current?.scrollIntoView({ block: "center" });
              }}>Back to evidence <span aria-hidden="true">↑</span></button>
            </details>
          )}
          {actions.length ? (
            <>
              <h3 className="cl-kicker">Copy, never auto-run</h3>
              {actions.map((row, index) => {
                const command = toText(row.command);
                return (
                  <div className="cl-packet-action-row" key={index}>
                    <div>
                      <strong>{toText(row.label).replaceAll("_", " ") || `Step ${index + 1}`}</strong>
                      {command && <code>{command}</code>}
                      {toText(row.reason) && <small>{toText(row.reason)}</small>}
                    </div>
                    {command && <button type="button" className="cl-copy-button"
                      aria-label={`Copy command ${index + 1}`} onClick={() => void copyCommand(command, index)}>Copy</button>}
                  </div>
                );
              })}
              <span role="status" className="cl-panel-note">{copyMessage}</span>
            </>
          ) : decision !== "act" && (
            <p className="cl-panel-note">Commands are withheld until the evidence supports action.</p>
          )}
          <dl className="cl-review-budget">
            <div><dt>Response tokens</dt><dd>{tokenLabel(asRecord(source.token_budget).actual_tokens)}</dd></div>
            <div><dt>Net token change</dt><dd>{asRecord(source.token_impact).baseline_kind === "unavailable" ? "Unknown" : tokenLabel(asRecord(source.token_impact).net_token_delta, true)}</dd></div>
          </dl>
          <small>Positive means fewer tokens than the comparison. Negative means more.</small>
        </aside>
      </div>
    </div>
  );
}

export function AgentPacketWorkbench({
  initialPacket = null, projects = [], suggestions = [], directory = "unavailable", onResultProject,
}: AgentPacketWorkbenchProps) {
  const [requested, setRequested] = useState<ReturnType<typeof readConsoleSelection>>("");
  const [topic, setTopic] = useState<string | null>(toText(asRecord(initialPacket).topic_path) || null);
  const focusOnOpen = useRef(false);
  const mountTopic = useCallback((input: HTMLInputElement | null) => {
    // Focus only on deliberate expansion, before the next keyboard action.
    if (input && focusOnOpen.current) {
      focusOnOpen.current = false;
      input.focus();
    }
  }, []);
  const [query, setQuery] = useState(toText(asRecord(initialPacket).query));
  const [project, setProject] = useState(toText(asRecord(initialPacket).project));
  const [packet, setPacket] = useState(initialPacket);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const topicProblem = topic === null ? "" : topicIssue(topic);
  const issue = topicProblem || questionIssue(project, query);
  const paths = topic === null ? [] : [...new Set(suggestions
    .filter((row) => row.project === project.trim() && !topicIssue(row.path))
    .map((row) => row.path))].slice(0, 200);
  const active = useRef<AbortController | null>(null);

  function invalidate() {
    active.current?.abort();
    active.current = null;
    setPacket(null);
    onResultProject?.("");
    setLoading(false);
    setError("");
  }

  useEffect(() => {
    if (!requested || directory !== "ready") return;
    const { project: name, topic: path, id } = requested;
    const current = () => {
      const pointer = readConsoleSelection();
      return pointer && pointer.id === id && pointer.project === name && pointer.topic === path;
    };
    if (!current()) {
      setRequested(null);
      return;
    }
    if (!projects.includes(name)) return;
    const apply = () => {
      setProject(name);
      setTopic(path || null);
      setRequested("");
    };
    if (!path || suggestions.some((row) => row.project === name && row.path === path)) {
      apply();
      return;
    }
    const unavailable = () => {
      if (!current()) {
        setRequested(null);
        return;
      }
      setProject(name);
      setTopic("");
      setRequested("");
      setError("The linked topic could not be confirmed. Enter a current topic or use the whole project.");
    };
    // The workspace overview can omit deeper topics. Confirm the exact
    // path against the project's hierarchy without posting a question.
    const controller = new AbortController();
    const params = new URLSearchParams({ project: name, depth: "8", limit: "1800", include_system: "0" });
    fetch("/api/telemetry/mindmap?" + params, {
      cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    }).then(async (response) => {
      const data = response.ok ? await response.json() : null;
      if (controller.signal.aborted) return;
      if (current() && data?.project === name && !data.error && !Object.keys(asRecord(data.errors)).length &&
          Array.isArray(data.nodes) && data.nodes.every((node: Record<string, unknown>) => node?.project === name) &&
          data.nodes.some((node: Record<string, unknown>) => node?.path === path)) {
        apply();
      } else {
        unavailable();
      }
    }).catch(() => {
      if (!controller.signal.aborted) unavailable();
    });
    return () => controller.abort();
  }, [requested, projects, directory, suggestions]);

  useEffect(() => {
    const loadSelection = () => {
      const selection = readConsoleSelection();
      if (selection === "") return;
      invalidate();
      setProject("");
      setTopic(null);
      setQuery("");
      setRequested(selection);
    };
    loadSelection();
    window.addEventListener("hashchange", loadSelection);
    // A restored tab must obtain a new response under the current session.
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) invalidate();
    };
    const hide = () => {
      if (document.hidden) invalidate();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pageshow", restore);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("hashchange", loadSelection);
      active.current?.abort();
    };
  }, [onResultProject]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const request = { query: query.trim(), project: project.trim(), ...(topic !== null ? { topic_path: topic } : {}) };
    invalidate();
    if (issue) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    try {
      const response = await fetch("/api/memory/agent-packet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(packetFailure(body?.error));
      if (body?.token_budget?.query_shortened === true) throw new Error(packetFailure("query_shortened"));
      if (body?.schema_id !== "agent_packet.v1" || body.ok !== true ||
          body.project !== request.project || body.query !== request.query) {
        throw new Error("The response could not be matched to this project and question.");
      }
      if (!packetTopicMatches(body, request.project, topic ?? "")) {
        throw new Error(packetFailure("topic_not_confirmed"));
      }
      setPacket(body);
      onResultProject?.(request.project);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setLoading(false);
      }
    }
  };

  return (
    <section className="cl-panel cl-agent-workbench" aria-labelledby="project-question">
      <header className="cl-question-head">
        <div>
          <p className="cl-kicker">Project memory</p>
          <h2 id="project-question">What does the evidence show?</h2>
        </div>
        <a className="cl-text-link" href="/setup">Try a first handoff</a>
      </header>
      <form className="cl-packet-form" data-topic={topic !== null} onSubmit={submit} autoComplete="off">
        <label>
          <span>Task or decision</span>
          <input value={query} onChange={(event) => { invalidate(); setQuery(event.target.value); }}
            placeholder="What did we decide?" aria-describedby="packet-help" />
        </label>
        <label>
          <span>Project</span>
          <input value={project} list="packet-projects" onChange={(event) => { invalidate(); setRequested(""); setProject(event.target.value); setTopic(null); }}
            placeholder="Project name" aria-describedby="packet-help" />
          <datalist id="packet-projects">
            {projects.slice(0, 100).map((name) => <option key={name} value={name} />)}
          </datalist>
        </label>
        {topic !== null && (
          <label>
            <span>Topic path</span>
            <input ref={mountTopic} value={topic} list="packet-topics" placeholder="release/decisions"
              aria-describedby="packet-help" aria-invalid={Boolean(topicProblem)} spellCheck={false}
              onChange={(event) => { invalidate(); setTopic(event.target.value); }} />
            <datalist id="packet-topics">
              {paths.map((path) => <option key={path} value={path} />)}
            </datalist>
          </label>
        )}
        <button className="cl-button" type="submit" disabled={loading || Boolean(issue)}>
          {loading ? "Retrieving" : error ? "Retry" : packet ? "Check again" : "Check evidence"}
        </button>
      </form>
      <div className="cl-question-state">
        <p id="packet-help" className="cl-panel-note" role="status">
          {loading ? (topic ? "Checking the selected topic…" : "Checking the selected project…") :
            requested && (directory === "loading" || (directory === "ready" && projects.includes(requested.project))) ?
              (requested.topic ? "Checking the linked topic…" : "Checking the project list…") :
            requested !== "" ? "The linked project is unavailable. Check your workspace or enter a project." :
            issue && (query || project || topic !== null) ? issue :
            packet ? <>Evidence for <strong>{project.trim()}</strong> · {query.trim()}</> :
            topic ? "Include this topic and its subtopics. Only sources with a confirmed topic can be reviewed." :
            "Choose one project and ask about a decision. You can review the sources and prepare a handoff."}
        </p>
        {loading ? <button type="button" className="cl-copy-button" onClick={invalidate}>Cancel</button> :
          (topic !== null || (project.trim() && !projectIssue(project))) && (
            <button type="button" className="cl-scope-toggle"
              aria-expanded={topic !== null} onClick={(event) => {
                invalidate();
                setRequested("");
                const open = topic === null;
                focusOnOpen.current = open;
                if (!open) event.currentTarget.focus();
                setTopic(open ? "" : null);
              }}>
              {topic === null ? "Narrow by topic" : "Use whole project"}
            </button>
          )}
      </div>
      {error && <div className="cl-alert-strip" role="alert"><strong>Evidence unavailable.</strong><span>{error}</span></div>}
      {packet ? <AgentPacketView packet={packet} /> : null}
    </section>
  );
}
