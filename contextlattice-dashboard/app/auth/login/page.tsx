"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { sanitizeCallbackUrl } from "@/lib/callback-url";
import { AccountAccess, AccountDestination, useSignInOptions } from "@/components/AccountAccess";
import { signInIssue } from "@/lib/signInOptions";

function ProviderMark({ provider }: { provider: string }) {
  const id = provider.toLowerCase();
  if (id === "github") {
    return <span className="auth-provider-glyph">GH</span>;
  }
  if (id === "google") {
    return <span className="auth-provider-glyph">GO</span>;
  }
  return <span className="auth-provider-glyph">ID</span>;
}

function LoginPageContent() {
  const options = useSignInOptions();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const oauthProviders = options.providers;
  const router = useRouter();
  const params = useSearchParams();
  const callbackUrl = sanitizeCallbackUrl(params.get("callbackUrl"));
  const providerHint = (params.get("provider") || "").toLowerCase();
  const providerAutoLaunchRef = useRef(false);

  function openProvider(id: string) {
    setError(null);
    void signIn(id, { callbackUrl }).catch(() => {
      setError("We could not open this sign-in option. Try again or use email.");
    });
  }

  useEffect(() => {
    if (providerAutoLaunchRef.current || !providerHint) return;
    const match = oauthProviders.find((provider) => provider.id === providerHint);
    if (!match) return;
    providerAutoLaunchRef.current = true;
    openProvider(match.id);
  }, [providerHint, oauthProviders, callbackUrl]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const result = await signIn("credentials", {
        redirect: false, email, password, callbackUrl,
      });
      const issue = signInIssue(result);
      if (issue) setError(issue);
      else router.push(callbackUrl);
    } catch {
      setError("We could not reach the sign-in service. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const providerHintMissing = providerHint && !options.loading && !options.unavailable &&
    !oauthProviders.some((provider) => provider.id === providerHint);

  return (
    <section className="auth-shell auth-shell--minimal">
      <div className="auth-panel auth-panel--login">
        <header className="auth-header">
          <div className="auth-brand-row" aria-label="ContextLattice">
            <span className="auth-brand-pixel">CL</span>
            <span className="auth-brand-text">ContextLattice</span>
          </div>
          <p className="auth-kicker">Hosted access</p>
          <h2 className="auth-title">Sign in to your workspace</h2>
          <AccountDestination callbackUrl={callbackUrl} />
        </header>

        <form onSubmit={handleSubmit} className="auth-form">
          <label className="auth-field">
            <span className="auth-label">Email</span>
            <input className="auth-input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label className="auth-field">
            <span className="auth-label">Password</span>
            <input className="auth-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {error ? <p role="alert" className="auth-error">{error}</p> : null}
          <button type="submit" className="auth-submit" disabled={loading}>{loading ? "Checking" : "Sign in"}</button>
        </form>

        {oauthProviders.length ? (
          <>
            <div className="auth-divider"><span>or</span></div>
            <div className="auth-provider-grid">
              {oauthProviders.map((provider) => (
                <button key={provider.id} className="auth-provider" onClick={() => openProvider(provider.id)} disabled={loading} type="button">
                  <ProviderMark provider={provider.id} />
                  <span>{provider.name}</span>
                </button>
              ))}
            </div>
          </>
        ) : null}

        {options.unavailable && <p role="status" className="auth-inline-warning">Other sign-in options are unavailable. You can still try email.</p>}
        {providerHintMissing ? <p className="auth-inline-warning">That sign-in option is unavailable. Choose another method.</p> : null}
        <p className="auth-meta"><a className="auth-link" href="/auth/request-reset">Reset password</a> · <a className="auth-link" href={`/auth/register?callbackUrl=${encodeURIComponent(callbackUrl)}`}>Create account</a></p>
      </div>
    </section>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<section className="auth-shell"><div className="auth-panel">Loading sign-in...</div></section>}>
      <AccountAccess><LoginPageContent /></AccountAccess>
    </Suspense>
  );
}
