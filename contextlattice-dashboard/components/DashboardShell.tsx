"use client";

import type { ReactNode } from "react";
import { AuthProvider } from "@/components/SessionProvider";
import { ShellNav } from "@/components/ShellNav";
import {
  DashboardAuthModeProvider,
  useDashboardAuthRequired,
} from "@/lib/useDashboardAuthMode";

export function DashboardShell({ children }: { children: ReactNode }) {
  const authMode = useDashboardAuthRequired();
  const authResolved = typeof authMode === "boolean";
  const authEnabled = authMode === true;

  return (
    <DashboardAuthModeProvider value={authMode}>
      <AuthProvider enabled={authEnabled}>
        <a className="shell-skip" href="#main-content">Skip to content</a>
        <header className="shell-header">
          <div className="shell-header-row">
            <h1 className="shell-title">
              <a href="/">
                <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5" />
                </svg>
                <span>Context<wbr />Lattice</span>
              </a>
            </h1>
            <ShellNav authEnabled={authEnabled} authResolved={authResolved} />
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="shell-main">{children}</main>
      </AuthProvider>
    </DashboardAuthModeProvider>
  );
}
