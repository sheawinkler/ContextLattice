"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  checkedDecisionBrief, exampleNote, findCitedDecision, matchesCurrentNote, memoryId, noteIssue,
  terminalCheck, terminalWrite, writeReceipt, type FirstNote, type HandoffMatch, type WriteReceipt,
} from "@/lib/firstHandoff";
import { packetFailure, questionIssue } from "@/lib/packetQuestion";
import { consoleDestination } from "@/lib/topicSelection";

type Sample = FirstNote & { question: string };
type Phase = "draft" | "saving" | "saved" | "uncertain" | "checking" | "matched";
type Props = {
  allowWriteKey?: boolean;
  requireWriteKey?: boolean;
  diagnostics?: ReactNode;
};

function focusStep(target: HTMLElement | null) {
  if (!target) return;
  target.focus({ preventScroll: true });
  const bounds = target.getBoundingClientRect();
  const space = target instanceof HTMLTextAreaElement ? 150 : 48;
  if (bounds.top < 110 || bounds.bottom + space > window.innerHeight) {
    target.scrollIntoView({ block: "center" });
  }
}

function StackCheck() {
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");
  const [services, setServices] = useState<{ name: string; healthy: boolean }[]>([]);

  async function check() {
    setRunning(true);
    setServices([]);
    setMessage("Checking services…");
    try {
      const response = await fetch("/api/memory/status", {
        cache: "no-store", signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result?.services)) throw new Error();
      const rows = result.services.filter((row: { name?: unknown; healthy?: unknown }) =>
        typeof row?.name === "string" && typeof row.healthy === "boolean");
      setServices(rows);
      setMessage(rows.length ? "Service check complete." : "No service status was returned.");
    } catch {
      setMessage("Status unavailable. Check the gateway connection and try again.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="handoff-status">
      <button type="button" className="cl-button" disabled={running} onClick={check}>
        Check services
      </button>
      <span role="status">{message}</span>
      {services.length > 0 && <ul>{services.map(({ name, healthy }) => (
        <li key={name}>{name} <strong>{healthy ? "Ready" : "Unavailable"}</strong></li>
      ))}</ul>}
    </div>
  );
}

function CopyField({ value, label, handoff = false }: { value: string; label: string; handoff?: boolean }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState("");
  const item = handoff ? "Handoff" : "Command";
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage(item + " copied.");
    } catch {
      field.current?.focus();
      field.current?.select();
      setMessage(item + " selected. Use your device’s copy command.");
    }
  }

  function download() {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([value], { type: "text/plain;charset=utf-8" }));
    link.href = url;
    link.download = "ContextLattice-handoff.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage("Download requested. Check your browser’s downloads.");
  }

  return (
    <div className="handoff-terminal">
      <label>
        <span>{label}</span>
        <textarea readOnly rows={handoff ? 10 : 3} value={value} spellCheck={false} ref={field} />
      </label>
      <div className="handoff-controls">
        <button className="cl-button" type="button" onClick={copy}>{handoff ? "Copy handoff" : "Copy command"}</button>
        {handoff && <button className="cl-button cl-button--secondary" type="button" onClick={download}>Save as text</button>}
        <span role="status">{message || (handoff ? "" : "Use a POSIX shell and the same gateway.")}</span>
      </div>
    </div>
  );
}

const gateHelp = {
  act: "The source supports this request. Inspect it before making changes.",
  verify: "Check the decision against current project state before acting.",
  abstain: "This result is too uncertain to act on. Ask a more specific question.",
};

// Download only the authored decision. A local copy never counts as a write,
// changes the recall phase or includes a project name, file path or key.
function DraftDownload({ content }: { content: string }) {
  const [message, setMessage] = useState("");
  useEffect(() => setMessage(""), [content]);

  function download() {
    if (!content.trim()) return;
    let url: string | undefined;
    const link = document.createElement("a");
    try {
      url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
      link.href = url;
      link.download = "ContextLattice-draft.md";
      document.body.appendChild(link);
      link.click();
      setMessage("Download requested. This local copy has no write receipt.");
    } catch {
      setMessage("The download could not start. Copy the decision text to keep it.");
    } finally {
      link.remove();
      if (url) {
        const pending = url;
        window.setTimeout(() => URL.revokeObjectURL(pending), 1000);
      }
    }
  }

  return (
    <>
      <button type="button" className="cl-button cl-button--secondary" disabled={!content.trim()}
        aria-describedby="write-hint" onClick={download}>
        Download draft (.md)
      </button>
      {message && <span role="status">{message}</span>}
    </>
  );
}

export default function FirstHandoff({ allowWriteKey, requireWriteKey, diagnostics }: Props) {
  const [sample, setSample] = useState<Sample>({ projectName: "", fileName: "", content: "", question: "" });
  const [phase, setPhase] = useState<Phase>("draft");
  const [match, setMatch] = useState<(HandoffMatch & { brief: string }) | null>(null);
  const [saved, setSaved] = useState<WriteReceipt | null>(null);
  const [error, setError] = useState("");
  const current = useRef<AbortController | null>(null);
  const [keyEntered, setKeyEntered] = useState(false);
  const needKey = requireWriteKey && !keyEntered;
  const writeKey = useRef<HTMLInputElement>(null);
  const contentField = useRef<HTMLTextAreaElement>(null);
  const questionField = useRef<HTMLTextAreaElement>(null);
  const receipt = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSample(exampleNote());
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        current.current?.abort();
        reset();
      }
    };
    window.addEventListener("pageshow", restore);
    return () => {
      current.current?.abort();
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  useEffect(() => {
    if (phase !== "matched" && phase !== "checking") return;
    // Do not leave a transferable result on screen across a tab change.
    function hide() {
      if (!document.hidden) return;
      current.current?.abort();
      current.current = null;
      setMatch(null);
      setPhase(saved ? "saved" : "uncertain");
    }
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [phase, saved]);

  const note = {
    projectName: sample.projectName.trim(),
    fileName: sample.fileName.trim(),
    content: sample.content.trim(),
  };
  const question = sample.question.trim();
  const busy = phase === "saving" || phase === "checking";
  const editable = phase === "draft";
  const issue = noteIssue(note);
  const queryIssue = questionIssue(note.projectName, question);
  const command = terminalCheck(note.projectName, question);
  const writeCommand = terminalWrite(note);
  const ready = Boolean(sample.fileName || sample.projectName || sample.content || sample.question);
  const unconfirmed = !saved && !editable && phase !== "saving";

  function change(field: keyof Sample, value: string) {
    setError("");
    setMatch(null);
    if (phase === "matched") setPhase(saved ? "saved" : "uncertain");
    setSample({ ...sample, [field]: value });
  }

  function reset() {
    setSample(exampleNote());
    setPhase("draft");
    setError("");
    setMatch(null);
    setSaved(null);
    setKeyEntered(false);
    if (writeKey.current) writeKey.current.value = "";
    requestAnimationFrame(() => focusStep(contentField.current));
  }

  function fromTerminal() {
    if (!editable || current.current || issue) return;
    setPhase("uncertain");
    setError("");
    requestAnimationFrame(() => focusStep(questionField.current));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const apiKey = allowWriteKey ? writeKey.current?.value.trim() : "";
    if (!editable || issue || current.current || (requireWriteKey && !apiKey)) return;
    const controller = new AbortController();
    current.current = controller;
    setKeyEntered(false);
    setPhase("saving");
    setError("");
    try {
      const response = await fetch("/api/memory/write", {
        method: "POST",
        headers: { "content-type": "application/json", ...(apiKey ? { "x-api-key": apiKey } : {}) },
        body: JSON.stringify({ ...note, topicPath: "agent/checkpoints" }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      });
      if (controller.signal.aborted) return;
      if (response.status >= 400 && response.status < 500) {
        setError(response.status === 401 || response.status === 403
          ? "This workspace requires write access. Check your account or use the local CLI."
          : response.status === 402
            ? "This workspace has a plan or usage limit. Review your account before retrying."
            : "The gateway declined the note. Check the project, file name and content.");
        setPhase("draft");
        return;
      }
      const result = response.ok ? writeReceipt(await response.json(), note) : null;
      if (!result) throw new Error();
      if (!controller.signal.aborted) {
        setSaved(result);
        setPhase("saved");
        requestAnimationFrame(() => focusStep(questionField.current));
      }
    } catch {
      if (!controller.signal.aborted) {
        setPhase("uncertain");
        setError("The write could not be confirmed. Check recall before saving anything else.");
      }
    } finally {
      if (current.current === controller) current.current = null;
    }
  }

  async function check(event: FormEvent) {
    event.preventDefault();
    if (editable || busy || queryIssue || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setPhase("checking");
    setMatch(null);
    setError("");
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]);
    try {
      // The answer and file name are deliberately absent from this request.
      const response = await fetch("/api/memory/agent-packet", {
        method: "POST", signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project: note.projectName, query: question }),
      });
      const packet = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(packetFailure(packet?.error));
        return;
      }
      const found = findCitedDecision(packet, note, question);
      if (!found) {
        setError("No exact citation yet. Try the question again after indexing or use more of the decision’s wording.");
        return;
      }
      const params = new URLSearchParams({ memory_id: memoryId(note) });
      const file = await fetch("/api/memory/raw?" + params, { cache: "no-store", signal });
      const stored = file.ok ? await file.json() : null;
      if (controller.signal.aborted) return;
      if (!matchesCurrentNote(stored, note, saved)) {
        setError("The citation and current file could not be matched. Inspect the note before relying on it.");
        return;
      }
      const brief = checkedDecisionBrief(packet, note, question, saved, stored, new Date());
      setMatch({ ...found, brief });
      setPhase("matched");
      requestAnimationFrame(() => focusStep(receipt.current));
    } catch {
      if (!controller.signal.aborted) {
        setError("Recall is unavailable. Check services below, then retry the question.");
      }
    } finally {
      if (!controller.signal.aborted) {
        setPhase((active) => active === "checking" ? (saved ? "saved" : "uncertain") : active);
      }
      if (current.current === controller) current.current = null;
    }
  }

  const canCheck = !editable && !busy && !queryIssue;
  return (
    <div className="handoff" data-phase={phase}>
      <section className="handoff-header" aria-labelledby="handoff-title">
        <div>
          <p className="cl-kicker">First handoff</p>
          <h2 id="handoff-title">Will your next agent remember?</h2>
          <p>Save one decision. Ask a fresh question and check its source.</p>
        </div>
        <ol aria-label="Handoff progress" className="handoff-steps">
          <li data-done={ready}>Draft</li>
          <li data-done={Boolean(saved)}>{saved ? "Saved" : unconfirmed ? "Unconfirmed" : "Save"}</li>
          <li data-done={Boolean(match)}>{match ? "Cited" : "Cite"}</li>
        </ol>
      </section>

      <div className="handoff-grid">
        <section className="handoff-panel" aria-labelledby="save-title">
          <p className="cl-kicker">01 / Current session</p>
          <h3 id="save-title">Leave a decision</h3>
          <form onSubmit={save} aria-busy={phase === "saving"}>
            <label htmlFor="handoff-decision">
              <span>Decision</span>
              <textarea id="handoff-decision" ref={contentField} value={sample.content} rows={3} readOnly={!editable}
                onChange={(event) => change("content", event.target.value)} />
            </label>
            <div className="handoff-path">
              <label>
                <span>Project</span>
                <input value={sample.projectName} readOnly={!editable} spellCheck={false}
                  onChange={(event) => change("projectName", event.target.value)} />
              </label>
              <label>
                <span>File name</span>
                <input value={sample.fileName} readOnly={!editable} spellCheck={false}
                  onChange={(event) => change("fileName", event.target.value)} />
              </label>
            </div>
            {editable && allowWriteKey && (
              <details>
                <summary>Use a workspace write key</summary>
                <label>
                  <span>API key for this write only</span>
                  <input type="password" autoComplete="off" ref={writeKey}
                    onChange={(event) => setKeyEntered(Boolean(event.target.value.trim()))} />
                </label>
              </details>
            )}
            {editable && needKey && (
              <p className="handoff-hint">
                {writeCommand ? "Use the CLI below or enter a workspace key for a browser write." :
                  "Enter a workspace key or use a single line of text to show the CLI command."}
              </p>
            )}
            <p id="write-hint" className="handoff-hint">
              {editable || phase === "saving"
                ? "Saving to the project may replace a file. A draft download contains only your decision. Leave out secrets."
                : "Starting a new example leaves any saved notes in place."}
            </p>
            <div className="handoff-controls">
              {(editable || phase === "saving") &&
                <button type="submit" className="cl-button handoff-primary" aria-describedby="write-hint"
                  disabled={!editable || Boolean(issue) || needKey}>
                  {phase === "saving" ? "Saving…" : "Save decision"}
                </button>}
              {editable && <DraftDownload content={sample.content} />}
              <span role="status" className={saved ? "handoff-success" : "handoff-warning"}>
                {editable ? (ready && issue) : phase === "saving" ? "" :
                  saved ? "Write confirmed" : "No write receipt"}
              </span>
            </div>
            {editable && error && <p className="handoff-warning" role="alert">{error}</p>}
          </form>
          {editable && writeCommand && (
            <details open={needKey || undefined}>
              <summary>{requireWriteKey ? "Save with the CLI" : "Use the CLI instead"}</summary>
              <CopyField value={writeCommand} key={writeCommand} label="Save this note from a terminal" />
              <button type="button" className="cl-button" onClick={fromTerminal}>I saved it in the CLI</button>
            </details>
          )}
        </section>

        <section className="handoff-panel" aria-labelledby="recall-title">
          <p className="cl-kicker">02 / Fresh request</p>
          <h3 id="recall-title">Find the source</h3>
          <form onSubmit={check} aria-busy={phase === "checking"}>
            <label htmlFor="handoff-question">
              <span>Question</span>
              <textarea id="handoff-question" ref={questionField} rows={3} value={sample.question} readOnly={busy}
                onChange={(event) => change("question", event.target.value)} />
            </label>
            <p id="recall-hint" className="handoff-hint">
              Only the project and question go into the search. Then we compare the cited text with the current file.
            </p>
            <div className="handoff-controls">
              <button type="submit" className="cl-button handoff-primary" disabled={!canCheck} aria-describedby="recall-hint">
                {phase === "checking" ? "Checking…" : match ? "Check again" : "Check recall"}
              </button>
              <span role="status">
                {queryIssue && ready ? queryIssue : editable ? "Save the decision first." :
                  phase === "checking" ? "Looking for a matching citation…" : null}
              </span>
            </div>
            {!editable && error && <p className="handoff-warning" role="alert">{error}</p>}
          </form>
          {match && (
            <div className="handoff-result" ref={receipt} tabIndex={-1} role="region" aria-labelledby="result-title">
              <h4 id="result-title">{saved ? "Citation and saved note match" : "Source found without a write receipt"}</h4>
              <blockquote>{match.text}</blockquote>
              <p className="handoff-citation">{match.citation}</p>
              <p><strong className={"cl-gate cl-gate--" + match.decision}>{match.decision}</strong> {gateHelp[match.decision]}</p>
              {match.brief && (
                <details className="handoff-transfer">
                  <summary>Review handoff</summary>
                  <p>Share this decision with your next agent. Check the project, file, question and full note before copying.</p>
                  <CopyField handoff value={match.brief} label="Handoff text" />
                </details>
              )}
            </div>
          )}
          {match && command && <CopyField key={command} value={command} label="Try the same question in another terminal" />}
        </section>
      </div>

      <div className="handoff-controls">
        <button className="cl-button" type="button" onClick={reset} disabled={busy}>New example</button>
        <a href="/console" className="handoff-link" onClick={(event) => {
          if (!match || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          window.location.assign(consoleDestination(note.projectName));
        }}>{match ? "Ask another question" : "Explore project memory"} →</a>
      </div>
      <details className="handoff-services">
        <summary>Connection and service status</summary>
        <StackCheck />
        {diagnostics}
      </details>
    </div>
  );
}
