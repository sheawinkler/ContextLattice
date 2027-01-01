"use client";

import { useState } from "react";
import { AccountAccess } from "@/components/AccountAccess";

function RequestResetContent() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setMessage(null);
    try {
      const response = await fetch("/api/auth/request-reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok || (await response.json())?.ok !== true) throw new Error();
      setMessage("Request received. If an account matches, check your inbox for instructions.");
    } catch {
      setMessage("We could not confirm your request. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="auth-shell">
      <div className="auth-panel">
        <header className="auth-header">
          <p className="auth-kicker">Account recovery</p>
          <h2 className="auth-title">Reset your password</h2>
          <p className="auth-subtitle">
            Enter the email address you use for this workspace.
          </p>
        </header>
        <form onSubmit={handleSubmit} className="auth-form">
          <label className="auth-field">
            <span className="auth-label">Email</span>
            <input
              className="auth-input"
              type="email" autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>
          {message ? <p role="status" className="auth-inline-warning">{message}</p> : null}
          <button type="submit" className="auth-submit" disabled={loading}>
            {loading ? "Sending..." : "Send reset link"}
          </button>
        </form>
        <p className="auth-meta"><a className="auth-link" href="/auth/login">Back to sign in</a></p>
      </div>
    </section>
  );
}

export default function RequestResetPage() {
  return <AccountAccess><RequestResetContent /></AccountAccess>;
}
