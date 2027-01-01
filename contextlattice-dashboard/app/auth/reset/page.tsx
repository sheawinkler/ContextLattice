"use client";

import { Suspense, useState } from "react";
import { AccountAccess } from "@/components/AccountAccess";
import { useSearchParams } from "next/navigation";

function ResetPageContent() {
  const params = useSearchParams();
  const [complete, setComplete] = useState(false);
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const token = params.get("token") || "";
  const email = params.get("email") || "";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading || !token || !email) return;
    setLoading(true);
    setMessage(null);
    try {
      const response = await fetch("/api/auth/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, token, password }),
        signal: AbortSignal.timeout(30000),
      });
      if (response.status === 400) {
        setMessage("Check the link or request a new one.");
        return;
      }
      if (response.status === 429) {
        setMessage("Too many attempts. Try again later.");
        return;
      }
      if (!response.ok || (await response.json())?.ok !== true) throw new Error();
      setPassword("");
      setComplete(true);
    } catch {
      setMessage("We could not confirm the update. Try signing in or request a new link.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="auth-shell">
      <div className="auth-panel">
        <header className="auth-header">
          <p className="auth-kicker">Set new credentials</p>
          <h2 className="auth-title">Reset your password</h2>
        </header>
        {complete ? <p role="status">Password updated. You can sign in now.</p> :
          !token || !email ? <p role="status">Open the full link from your email or request a new one.</p> : (
            <form onSubmit={handleSubmit} className="auth-form">
              <label className="auth-field">
                <span className="auth-label">New password · 8 characters minimum</span>
                <input
                  className="auth-input"
                  type="password" autoComplete="new-password" minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </label>
              {message ? <p role="status" className="auth-inline-warning">{message}</p> : null}
              <button type="submit" className="auth-submit" disabled={loading}>
                {loading ? "Updating..." : "Reset password"}
              </button>
            </form>
        )}
        <p className="auth-meta">
          {!complete && <><a className="auth-link" href="/auth/request-reset">Request a new link</a> · </>}
          <a className="auth-link" href="/auth/login">Sign in</a>
        </p>
      </div>
    </section>
  );
}

export default function ResetPage() {
  return (
    <Suspense
      fallback={
        <section className="auth-shell">
          <div className="auth-panel">Loading reset form...</div>
        </section>
      }
    >
      <AccountAccess><ResetPageContent /></AccountAccess>
    </Suspense>
  );
}
