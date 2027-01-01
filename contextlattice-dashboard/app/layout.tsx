import type { ReactNode } from "react";
// Keep the dashboard independent of external font servers, including at build time.
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/ibm-plex-mono/700.css";
import "@fontsource/vt323/400.css";
import "./globals.css";
import { DashboardShell } from "@/components/DashboardShell";
import { COMMERCIAL_TRUTH } from "@/lib/billing/commercial.generated";

export const metadata = {
  title: "ContextLattice",
  description: COMMERCIAL_TRUTH.product.canonical_description,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="shell-body">
        <DashboardShell>{children}</DashboardShell>
      </body>
    </html>
  );
}
