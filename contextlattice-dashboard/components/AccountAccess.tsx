"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useDashboardAuthRequired } from "@/lib/useDashboardAuthMode";
import { ALL_PLANS } from "@/lib/billing/plans";
import { signInOptions, type SignInOption } from "@/lib/signInOptions";

export function AccountAccess({ children }: { children: ReactNode }) {
  const mode = useDashboardAuthRequired();
  if (mode === true) return <>{children}</>;
  return (
    <section className="auth-shell auth-shell--minimal">
      <div className="auth-panel auth-panel--local">
        <div className="auth-brand-row">
          <span className="auth-brand-pixel" aria-hidden="true">CL</span>
          <span className="auth-brand-text">ContextLattice</span>
        </div>
        {mode === null ? <p role="status">Checking account access…</p> :
          mode === "unavailable" ? (
            <>
              <h2 className="auth-title">Account status unavailable</h2>
              <p role="alert" className="auth-subtitle">We could not check whether this dashboard uses accounts.</p>
              <button type="button" className="auth-submit" onClick={() => window.location.reload()}>Try again</button>
            </>
          ) : (
            <>
              <p className="auth-kicker">Local dashboard</p>
              <h2 className="auth-title">No login required here.</h2>
              <p className="auth-subtitle">
                This dashboard runs without accounts. Save a decision, then check whether a new session can find it.
              </p>
              <div className="auth-local-actions">
                <a className="auth-submit auth-submit--link" href="/setup">Try a first handoff</a>
                <a className="auth-link auth-link--quiet" href="/console">Open Console</a>
                <a className="auth-link auth-link--quiet" href="/pricing">Compare plans</a>
              </div>
            </>
          )}
      </div>
    </section>
  );
}

// Mount this hook only inside AccountAccess, after hosted mode is confirmed.
export function useSignInOptions() {
  const [providers, setProviders] = useState<SignInOption[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/providers", {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    }).then(async (response) => {
      if (!response.ok) throw new Error();
      const list = signInOptions(await response.json());
      if (!controller.signal.aborted) setProviders(list);
    }).catch(() => {
      if (!controller.signal.aborted) setUnavailable(true);
    });
    return () => controller.abort();
  }, []);
  return { providers: providers ?? [], loading: providers === null && !unavailable, unavailable };
}

export function AccountDestination({ callbackUrl }: { callbackUrl: string }) {
  const destination = new URL(callbackUrl, "https://dashboard.invalid");
  const selected = destination.pathname === "/billing" && ALL_PLANS.find((plan) =>
    plan.purchasable && plan.id === destination.searchParams.get("plan"));
  return (
    <p className="auth-subtitle">
      {selected ? <>Continue to <strong>{selected.name}</strong> to review pricing before checkout.</> :
        "Use your account to return to this workspace."}
    </p>
  );
}
