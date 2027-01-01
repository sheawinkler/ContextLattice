"use client";

import { useEffect, useState } from "react";
import WorkspaceBudget from "@/components/WorkspaceBudget";
import "./settings.css";
import { useDashboardAuthRequired } from "@/lib/useDashboardAuthMode";

type Workspace = {
  id: string;
  name: string;
  slug: string;
  role: string;
  status?: string;
};

type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  scopes?: string | null;
  createdAt: string;
  lastUsedAt?: string | null;
};

type AuditLog = {
  id: string;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  createdAt: string;
};

function formatDate(value?: string | null) {
  if (!value) return "--";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "--" : date.toLocaleString();
}

function SecretOutput({ label, value }: { label: string; value: string }) {
  return (
    <div className="cl-secret-card">
      <span className="cl-label">{label}</span>
      <p>Copy now. This value is only shown once.</p>
      <code>{value}</code>
    </div>
  );
}

export default function SettingsPage() {
  const authRequired = useDashboardAuthRequired();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyScopes, setNewKeyScopes] = useState("");
  const [newKeyValue, setNewKeyValue] = useState<string | null>(null);
  const [keyLimit, setKeyLimit] = useState<number | null>(null);
  const [planId, setPlanId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLog[] | null>(null);
  const [checking, setChecking] = useState(true);

  async function loadWorkspace() {
    const res = await fetch("/api/workspace/current", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return;
    const data = await res.json();
    setWorkspace(data.workspace);
  }

  async function loadKeys() {
    const res = await fetch("/api/workspace/api-keys", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return;
    const data = await res.json();
    setKeys(data.keys || []);
    setKeyLimit(
      data.limit === null || typeof data.limit === "number" ? data.limit : null,
    );
    setPlanId(typeof data.planId === "string" ? data.planId : null);
  }

  async function loadAuditLogs() {
    try {
      const res = await fetch("/api/workspace/audit?limit=20", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      const data = res.ok ? await res.json() : null;
      setAuditLogs(Array.isArray(data?.logs) ? data.logs : null);
    } catch {
      setAuditLogs(null);
    }
  }

  useEffect(() => {
    if (authRequired === true) {
      void Promise.allSettled([loadWorkspace(), loadKeys(), loadAuditLogs()]).then(() => setChecking(false));
    }
  }, [authRequired]);

  async function createKey() {
    const name = newKeyName.trim();
    if (!name) {
      setMessage("Name the key before creating it.");
      return;
    }
    setMessage(null);
    setNewKeyValue(null);
    const res = await fetch("/api/workspace/api-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, scopes: newKeyScopes.trim() || undefined }),
    });
    const data = await res.json();
    if (!res.ok) {
      setMessage(data?.error || "Failed to create key");
      return;
    }
    setNewKeyValue(data.key?.apiKey || null);
    setNewKeyName("");
    setNewKeyScopes("");
    void loadKeys().catch(() => setMessage("Reload to check the current API keys."));
  }

  async function revokeKey(id: string) {
    setMessage(null);
    const res = await fetch(`/api/workspace/api-keys/${id}`, { method: "DELETE" });
    if (!res.ok) {
      setMessage("Failed to revoke key");
      return;
    }
    void loadKeys().catch(() => setMessage("Reload to check the current API keys."));
  }

  async function exportWorkspace() {
    setMessage(null);
    const res = await fetch("/api/workspace/export");
    if (!res.ok) {
      setMessage("Failed to export workspace");
      return;
    }
    const data = await res.json();
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `contextlattice-export-${Date.now()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function requestDeletion() {
    setMessage(null);
    if (!confirm("This will request workspace deletion and revoke API keys. Continue?")) {
      return;
    }
    const res = await fetch("/api/workspace/delete", { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      setMessage(data?.error || "Failed to request deletion");
      return;
    }
    setMessage("Deletion request submitted.");
    void loadWorkspace();
    void loadKeys().catch(() => setMessage("Reload to check the current API keys."));
    void loadAuditLogs();
  }

  if (authRequired === null) {
    return (
      <div className="cl-page cl-settings-page">
        <section className="cl-panel cl-settings-state">
          <p className="cl-kicker">Settings // boundary check</p>
          <h2>Resolving dashboard mode.</h2>
          <p>Workspace data stays sealed until the server confirms the active auth boundary.</p>
        </section>
      </div>
    );
  }

  if (authRequired === "unavailable") {
    return (
      <div className="cl-page cl-settings-page">
        <section className="cl-panel cl-settings-state">
          <p className="cl-kicker">Settings // safe stop</p>
          <h2>Auth mode is unavailable.</h2>
          <p>Workspace settings were not requested. Restore the dashboard server boundary and reload.</p>
        </section>
      </div>
    );
  }

  if (!authRequired) {
    return (
      <div className="cl-page cl-settings-page">
        <section className="cl-hero cl-hero--compact">
          <div className="cl-hero-copy">
            <p className="cl-kicker">Settings // local mode</p>
            <h2>Local runtime settings stay local.</h2>
            <p>
              Account, workspace, billing, and hosted support controls are disabled in the
              account-free dashboard. Configure the local runtime through <code>.env</code> and
              the ContextLattice CLI.
            </p>
          </div>
          <div className="cl-overview-stamp">
            <span>auth mode</span>
            <strong>local open</strong>
            <small>no workspace requests</small>
          </div>
        </section>
      </div>
    );
  }

  if (checking || !workspace || workspace.status !== "active") {
    return (
      <div className="cl-page cl-settings-page">
        <section className="cl-panel cl-settings-state" role="status">
          {checking ? <p>Checking workspace settings…</p> : (
            <>
              <p>Could not verify an active workspace.</p>
              <button className="cl-button" type="button" onClick={() => window.location.reload()}>Reload settings</button>
            </>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="cl-page cl-settings-page settings-hosted">
      <section className="cl-hero cl-hero--compact">
        <div className="cl-hero-copy">
          <p className="cl-kicker">Workspace settings</p>
          <h2>{workspace?.name || "Workspace"}</h2>
          <p>Manage access and usage limits, export workspace data and review recent activity.</p>
        </div>
        <div className="cl-overview-stamp">
          <span>workspace</span>
          <strong>{workspace?.role || "signed out"}</strong>
          <small>{workspace?.slug || "local dashboard"}</small>
        </div>
      </section>

      {message ? <section className="cl-alert-strip"><strong>Settings notice.</strong><span>{message}</span></section> : null}

      <section className="cl-settings-grid">
        <article className="cl-panel cl-settings-card cl-settings-card--identity">
          <div className="cl-section-head">
            <div>
              <p className="cl-kicker">workspace</p>
              <h3>{workspace?.name || "Sign in to manage"}</h3>
            </div>
            <span className="cl-badge">{workspace?.status || workspace?.role || "local"}</span>
          </div>
          {workspace ? (
            <div className="cl-definition-grid">
              <span>Name</span><strong>{workspace.name}</strong>
              <span>Slug</span><strong>{workspace.slug}</strong>
              <span>Role</span><strong>{workspace.role}</strong>
              {workspace.status ? <><span>Status</span><strong>{workspace.status}</strong></> : null}
            </div>
          ) : (
            <p className="cl-panel-note">Sign in when this deployment has account mode enabled. Local OSS mode does not require dashboard auth.</p>
          )}
        </article>

        <article className="cl-panel cl-settings-card">
          <div className="cl-section-head">
            <div>
              <p className="cl-kicker">runtime access</p>
              <h3>API keys</h3>
            </div>
            <span className="cl-badge">{planId ? `${keys.length}/${keyLimit === null ? "unlimited" : keyLimit}` : "locked"}</span>
          </div>
          <p className="cl-panel-note">Keys are shown once. Add only the scopes this integration actually needs.</p>
          <div className="cl-form-grid">
            <label className="cl-field">
              <span>Key name</span>
              <input value={newKeyName} onChange={(e) => setNewKeyName(e.target.value)} placeholder="example: CI write key" />
            </label>
            <label className="cl-field">
              <span>Scopes</span>
              <input value={newKeyScopes} onChange={(e) => setNewKeyScopes(e.target.value)} placeholder="memory:write,usage:write" />
            </label>
            <button className="cl-button" onClick={createKey} disabled={!newKeyName.trim()} type="button">Create key</button>
          </div>
          {newKeyValue ? <SecretOutput label="new api key" value={newKeyValue} /> : null}
          <div className="cl-settings-list">
            {keys.length === 0 ? <p className="cl-empty">No keys yet.</p> : keys.map((key) => (
              <div className="cl-settings-row" key={key.id}>
                <div>
                  <strong>{key.name}</strong>
                  <span>{key.prefix}... / {key.scopes || "default scopes"} / created {formatDate(key.createdAt)}</span>
                </div>
                <button className="cl-text-button" onClick={() => revokeKey(key.id)} type="button">Revoke</button>
              </div>
            ))}
          </div>
        </article>

        {workspace && (workspace.role === "owner" || workspace.role === "admin") ? (
          <WorkspaceBudget key={workspace.id} workspaceId={workspace.id} onChange={() => void loadAuditLogs()} />
        ) : null}

        <article className="cl-panel cl-settings-card">
          <div className="cl-section-head">
            <div>
              <p className="cl-kicker">portability</p>
              <h3>Data export</h3>
            </div>
          </div>
          <p className="cl-panel-note">Export workspace metadata, usage, and audit logs. Memory bank files are exported from the memory store separately.</p>
          <button className="cl-button cl-button--secondary" onClick={exportWorkspace} type="button">Download export JSON</button>
        </article>

        <article className="cl-panel cl-settings-card cl-settings-card--danger">
          <div className="cl-section-head">
            <div>
              <p className="cl-kicker">danger rail</p>
              <h3>Deletion request</h3>
            </div>
          </div>
          <p className="cl-panel-note">Request workspace deletion and revoke active API keys immediately.</p>
          <button className="cl-button cl-button--danger" onClick={requestDeletion} type="button">Request deletion</button>
        </article>
      </section>

      <section className="cl-panel">
        <div className="cl-section-head">
          <div>
            <p className="cl-kicker">audit</p>
            <h3>Administrative trail</h3>
          </div>
          {auditLogs && <span className="cl-badge">{auditLogs.length} events</span>}
        </div>
        <div className="cl-settings-list cl-settings-list--audit">
          {!auditLogs ? <button className="cl-text-button" type="button" onClick={() => void loadAuditLogs()}>
            Activity unavailable. Retry
          </button> : auditLogs.length === 0 ? <p className="cl-empty">No audit events yet.</p> : auditLogs.map((log) => (
            <div className="cl-settings-row" key={log.id}>
              <div>
                <strong>{log.action}</strong>
                <span>{log.targetType || "system"} / {formatDate(log.createdAt)}</span>
              </div>
              <code>{log.targetId ? log.targetId.slice(0, 8) : "--"}</code>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
