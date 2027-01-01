"use client";

import { useEffect, useRef, useState } from "react";
import type { Session } from "next-auth";
import { usePathname } from "next/navigation";
import { signOut, useSession } from "next-auth/react";

const PRIVATE_NAV_LINKS = [
  { href: "/console", label: "Console" },
  { href: "/setup", label: "Handoff" },
  { href: "/overview", label: "Overview" },
  { href: "/mindmap", label: "Topics" },
  { href: "/status", label: "Status" },
  { href: "/settings", label: "Settings" },
];

const PUBLIC_NAV_LINKS = [
  { href: "/pricing", label: "Pricing" },
  { href: "/downloads", label: "Install" },
  { href: "/legal/terms", label: "Legal" },
];

export function shellNavLinks(authEnabled: boolean, isSignedIn: boolean) {
  if (authEnabled && !isSignedIn) return [...PUBLIC_NAV_LINKS];
  return [...PRIVATE_NAV_LINKS, ...PUBLIC_NAV_LINKS];
}

type NavLink = { href: string; label: string };

export function currentNavLink(href: string, path: string) {
  const current = path.replace(/\/+$/, "") || "/";
  if (href === "/legal/terms" && current.startsWith("/legal/")) {
    return current === href ? "page" : "location";
  }
  if (current === href) return "page";
  return current.startsWith(href + "/") ? "location" : undefined;
}

function NavLinks({ links, path }: { links: NavLink[]; path: string }) {
  return links.map(({ href, label }) => (
    <a key={href} className="shell-nav-link" href={href} aria-current={currentNavLink(href, path)}>
      {label}
    </a>
  ));
}

function Navigation({
  links,
  account,
  signIn = false,
}: {
  links: NavLink[];
  account?: Session["user"];
  signIn?: boolean;
}) {
  const pathname = usePathname();
  const rowNav = useRef<HTMLElement>(null);
  const disclosure = useRef<HTMLDetailsElement>(null);
  const [wide, setWide] = useState(false);

  const isResource = (link: NavLink) => PUBLIC_NAV_LINKS.some((item) => item.href === link.href);
  const workspace = links.filter((link) => !isResource(link));
  const resources = links.filter(isResource);
  const direct = wide ? (workspace.length ? workspace : resources) : [];
  const sections = [
    { title: "Workspace", links: workspace },
    { title: "Resources", links: resources },
  ].filter((group) => group.links.length && group.links !== direct);
  const hasMenu = sections.length > 0 || !!account;
  const currentInMenu = sections.some((group) => group.links.some((link) => currentNavLink(link.href, pathname)));

  useEffect(() => {
    // Page text size can change independently of the viewport. Keep a
    // single set of links in the tab order even when the layout changes.
    const row = rowNav.current?.parentElement;
    if (!row || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      setWide(row.clientWidth >= 72 * rem);
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const menu = disclosure.current;
    if (!menu) return;
    menu.open = false;
    const dismiss = (event: Event) => {
      if (menu.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (menu.open && event.key === "Escape") {
        menu.open = false;
        menu.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [wide, pathname, hasMenu]);

  const name = account?.name?.trim() || account?.email?.split("@")[0] || "Account";
  const access = signIn && (
    <>
      <a className="shell-nav-link" href="/auth/register" aria-current={currentNavLink("/auth/register", pathname)}>
        Create account
      </a>
      <a className="shell-nav-link shell-nav-action" href="/auth/login" aria-current={currentNavLink("/auth/login", pathname)}>
        Sign in
      </a>
    </>
  );

  return (
    <nav ref={rowNav} className="shell-nav" aria-label="Primary">
      <NavLinks links={direct} path={pathname} />
      {wide && access}
      {hasMenu && (
        <details ref={disclosure} className="shell-menu">
          <summary data-current={currentInMenu || undefined}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M1 3h14M1 8h14M1 13h14" />
              <path d="m2 2 12 12M14 2 2 14" />
            </svg>
            Menu
          </summary>
          <div className="shell-menu-panel">
            {sections.map((group) => (
              <div className="shell-menu-group" key={group.title}>
                <span className="shell-menu-label">{group.title}</span>
                <NavLinks links={group.links} path={pathname} />
              </div>
            ))}
            {account && (
              <div className="shell-menu-group">
                <span className="shell-account-chip" title={account.email || undefined}>{name}</span>
                <button className="shell-nav-link shell-nav-action" type="button"
                  onClick={() => signOut({ callbackUrl: "/auth/login" })}>
                  Sign out
                </button>
              </div>
            )}
            {!wide && access && <div className="shell-menu-group">{access}</div>}
          </div>
        </details>
      )}
    </nav>
  );
}

function HostedNavigation() {
  const { data: session, status } = useSession();
  const account = status === "authenticated" ? session?.user : undefined;
  return <Navigation links={shellNavLinks(true, !!account)} account={account} signIn={status === "unauthenticated"} />;
}

export function ShellNav({
  authEnabled,
  authResolved = true,
}: {
  authEnabled: boolean;
  authResolved?: boolean;
}) {
  if (!authResolved) return <Navigation links={PUBLIC_NAV_LINKS} />;
  return authEnabled ? <HostedNavigation /> : <Navigation links={shellNavLinks(false, false)} />;
}
