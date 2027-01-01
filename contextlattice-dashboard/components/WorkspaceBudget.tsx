"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  decimalAmount, isSavedBudget, parseBudgetDraft, removedLimits, sameLimits, type SavedBudget,
} from "@/lib/usage/budgetLimits";

type Snapshot = {
  budget: SavedBudget | null;
  usage: { tokens: number; costUsd: number };
  canEdit: boolean;
  enforced: boolean;
};

const endpoint = "/api/workspace/budget";

export default function WorkspaceBudget({ workspaceId, onChange }: {
  workspaceId: string;
  onChange: () => void;
}) {
  const [current, setCurrent] = useState<Snapshot | null>(null);
  const [tokens, setTokens] = useState("");
  const [cost, setCost] = useState("");
  const [mode, setMode] = useState<"loading" | "ready" | "confirm" | "saving" | "reload">("loading");
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState<"tokens" | "cost" | null>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  const tokenInput = useRef<HTMLInputElement>(null);
  const costInput = useRef<HTMLInputElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);
  const live = useRef(false);

  function fill(budget: SavedBudget | null) {
    setTokens(budget?.tokenLimit == null ? "" : String(budget.tokenLimit));
    setCost(budget?.costLimitUsd == null ? "" : decimalAmount(budget.costLimitUsd));
    setInvalid(null);
    setError("");
  }

  useEffect(() => {
    const controller = new AbortController();
    live.current = true;
    async function read() {
      setMode("loading");
      setError("");
      setMessage("");
      try {
        const res = await fetch(endpoint, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        const data = res.ok ? await res.json() : null;
        if (data?.ok !== true || data.workspaceId !== workspaceId ||
          !(data.budget === null || isSavedBudget(data.budget, workspaceId)) ||
          typeof data.enforced !== "boolean" || typeof data.canEdit !== "boolean" ||
          !Number.isSafeInteger(data.usage?.tokens) || data.usage.tokens < 0 ||
          !Number.isFinite(data.usage?.costUsd) || data.usage.costUsd < 0) {
          throw new Error("Budget unavailable");
        }
        if (controller.signal.aborted) return;
        setCurrent(data);
        fill(data.budget);
        setMode("ready");
      } catch {
        if (controller.signal.aborted) return;
        setMode("reload");
        setError("Could not verify this workspace’s limits. Reload the budget to try again.");
      }
    }
    void read();
    return () => { live.current = false; controller.abort(); };
  }, [revision, workspaceId]);

  useEffect(() => {
    if (mode === "confirm") confirmation.current?.focus();
  }, [mode]);

  const parsed = parseBudgetDraft(tokens, cost);
  const saved = current?.budget ?? null;
  const removed = parsed.limits ? removedLimits(saved, parsed.limits) : [];
  const unchanged = parsed.limits && sameLimits(saved, parsed.limits);
  const editable = mode === "ready" && current?.canEdit;

  function edit() {
    setMessage("");
    setError("");
    setInvalid(null);
  }

  async function save(event: FormEvent, confirmRemoval = false) {
    event.preventDefault();
    if (saving.current || !current?.canEdit || unchanged || mode !== (confirmRemoval ? "confirm" : "ready")) return;
    if (!parsed.limits) {
      setError(parsed.error);
      setInvalid(parsed.field);
      (parsed.field === "tokens" ? tokenInput : costInput).current?.focus();
      return;
    }
    if (removed.length && !confirmRemoval) {
      setMode("confirm");
      return;
    }
    saving.current = true;
    setMode("saving");
    setMessage("");
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({
          workspaceId, expectedBudgetId: saved?.id ?? null, ...parsed.limits, confirmRemoval,
        }),
      });
      const data = res.ok ? await res.json() : null;
      if (!live.current) return;
      if (data?.ok !== true || data.workspaceId !== workspaceId ||
          !isSavedBudget(data.budget, workspaceId) || !sameLimits(data.budget, parsed.limits)) {
        setMode("reload");
        setError(res.status === 409
          ? "The workspace or budget changed. Reload before making another edit."
          : "Could not confirm the change. Reload to check the saved limits.");
        return;
      }
      setCurrent({ ...current, budget: data.budget });
      fill(data.budget);
      setMode("ready");
      setMessage("Budget saved.");
      onChange();
    } catch {
      if (!live.current) return;
      setMode("reload");
      setError("Could not confirm the change. Reload to check the saved limits.");
    } finally {
      saving.current = false;
    }
  }

  return (
    <article className="cl-panel cl-settings-card budget" aria-labelledby="budget-title">
      <div className="cl-section-head">
        <div>
          <p className="cl-kicker">Monthly · UTC</p>
          <h3 id="budget-title">Usage budgets</h3>
        </div>
        {current && mode !== "reload" && mode !== "loading" ? (
          <span className="cl-badge">{current.enforced ? "Checks on" : "Checks off"}</span>
        ) : null}
      </div>
      <p className="cl-panel-note">
        These checks cover dashboard memory writes and reported usage. They do not cap your provider bill.
      </p>
      {current && !current.enforced ? <p role="alert">The server records usage without enforcing these limits.</p> : null}
      {current && !current.canEdit ? <p role="status">Editing is unavailable for this workspace.</p> : null}
      {current && mode === "reload" ? <p className="cl-panel-note">Last checked values may be out of date.</p> : null}
      <dl className="budget-totals">
        <div>
          <dt>Tokens this month</dt>
          <dd>{current ? current.usage.tokens.toLocaleString("en-US") : "—"}</dd>
          <dd>{current ? saved?.tokenLimit == null ? "No token limit" : "Limit " + saved.tokenLimit.toLocaleString("en-US") : "—"}</dd>
        </div>
        <div>
          <dt>Reported cost</dt>
          <dd>{current ? "$" + decimalAmount(current.usage.costUsd) : "—"}</dd>
          <dd>{current ? saved?.costLimitUsd == null ? "No cost limit" : "Limit $" + decimalAmount(saved.costLimitUsd) : "—"}</dd>
        </div>
      </dl>
      <p id="budget-help" className="cl-panel-note">With checks on, zero blocks positive usage for that limit. Clear a field to remove its limit after confirmation.</p>
      <form className="budget-form" onSubmit={(event) => void save(event)}>
        <label className="cl-field">
          <span>Token limit</span>
          <input ref={tokenInput} inputMode="numeric" disabled={!editable} value={tokens}
            aria-invalid={invalid === "tokens"} aria-describedby={invalid === "tokens" ? "budget-error" : "budget-help"}
            onChange={(e) => { edit(); setTokens(e.target.value); }} />
        </label>
        <label className="cl-field">
          <span>Cost limit (USD)</span>
          <input ref={costInput} inputMode="decimal" disabled={!editable} value={cost}
            aria-invalid={invalid === "cost"} aria-describedby={invalid === "cost" ? "budget-error" : "budget-help"}
            onChange={(e) => { edit(); setCost(e.target.value); }} />
        </label>
        {mode === "confirm" ? (
          <div className="budget-confirm" ref={confirmation} role="group" aria-label="Confirm removal" tabIndex={-1}>
            <p>Remove the {removed.join(" and ")} {removed.length === 1 ? "limit" : "limits"} for this workspace?</p>
            <button className="cl-button cl-button--danger" type="button" onClick={(event) => void save(event, true)}>
              Confirm removal
            </button>
            <button className="cl-text-button" type="button" onClick={() => {
              setMode("ready");
              requestAnimationFrame(() => submitButton.current?.focus());
            }}>Cancel</button>
          </div>
        ) : (
          <div className="budget-actions">
            <button className="cl-button cl-button--secondary" ref={submitButton} disabled={!editable || !!unchanged} type="submit">
              Save budget
            </button>
            {mode === "reload" ? (
              <button className="cl-text-button" type="button" onClick={() => setRevision((v) => v + 1)}>
                {current ? "Discard draft and reload budget" : "Reload budget"}
              </button>
            ) : editable && !unchanged ? (
              <button className="cl-text-button" type="button" onClick={() => fill(saved)}>Undo edits</button>
            ) : null}
          </div>
        )}
      </form>
      {error ? <p id="budget-error" role="alert">{error}</p> : null}
      <p role="status">{mode === "loading" ? "Checking limits…" : mode === "saving" ? "Saving budget…" : message}</p>
    </article>
  );
}
