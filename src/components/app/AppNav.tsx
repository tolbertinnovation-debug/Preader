"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { History, Image as ImageIcon, LayoutTemplate, LogOut, PenLine, ScanSearch, Settings, ShieldCheck, SpellCheck } from "lucide-react";
import { Logo } from "@/components/logo";
import { cx } from "@/components/ui";
import { api } from "@/lib/client";

const LINKS = [
  { href: "/app", label: "Write", icon: PenLine },
  { href: "/app/editor", label: "Editor", icon: SpellCheck },
  { href: "/app/images", label: "Images", icon: ImageIcon },
  { href: "/app/design", label: "Design", icon: LayoutTemplate },
  { href: "/app/authorship", label: "Authorship", icon: ShieldCheck },
  { href: "/app/detect", label: "Detect", icon: ScanSearch },
  { href: "/app/history", label: "History", icon: History },
];
const SETTINGS = { href: "/app/settings", label: "Settings", icon: Settings };

export function AppNav({ name, used, limit, showImages = true }: { name: string; used: number; limit: number; showImages?: boolean }) {
  const pathname = usePathname();
  const links = showImages ? LINKS : LINKS.filter((l) => l.href !== "/app/images");
  const router = useRouter();
  const pct = Math.min(100, Math.round((used / limit) * 100));

  async function logout() {
    await api("/api/auth/logout", { method: "POST", body: {} }).catch(() => {});
    router.replace("/login");
    router.refresh();
  }

  const isActive = (href: string) => (href === "/app" ? pathname === "/app" : pathname.startsWith(href));

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-line bg-canvas/85 backdrop-blur-md">
        <div className="kente h-1" aria-hidden />
        <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-4 px-4 sm:px-6">
          <Logo href="/app" />
          <nav className="ml-4 hidden items-center gap-1 md:flex" aria-label="Main">
            {[...links, SETTINGS].map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                title={label}
                aria-label={label}
                className={cx(
                  "inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
                  isActive(href) ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink",
                )}
              >
                <Icon className="size-4" /> <span className="hidden lg:inline">{label}</span>
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <div className="hidden text-right sm:block" title="Words rewritten in the last 24 hours">
              <div className="text-[11px] font-medium text-muted">
                {used.toLocaleString()} / {limit.toLocaleString()} words today
              </div>
              <div className="mt-1 h-1.5 w-36 overflow-hidden rounded-full bg-sunken">
                <div className={cx("h-full rounded-full", pct > 90 ? "bg-risk-high" : "bg-gold")} style={{ width: `${pct}%` }} />
              </div>
            </div>
            <span className="hidden max-w-32 truncate text-sm font-medium text-ink-soft lg:block">{name}</span>
            {/* On phones Settings lives here; the bottom bar holds the main tools. */}
            <Link
              href={SETTINGS.href}
              className={cx(
                "inline-flex size-9 items-center justify-center rounded-lg hover:bg-sunken hover:text-ink md:hidden",
                isActive(SETTINGS.href) ? "bg-sunken text-forest" : "text-muted",
              )}
              aria-label="Settings"
              title="Settings"
            >
              <Settings className="size-4" />
            </Link>
            <button
              type="button"
              onClick={logout}
              className="inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-sunken hover:text-ink"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </header>
      {/* Mobile bottom navigation */}
      <nav
        aria-label="Main"
        style={{ gridTemplateColumns: `repeat(${links.length}, minmax(0, 1fr))` }}
        className="fixed inset-x-0 bottom-0 z-30 grid border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        {links.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className={cx("flex min-w-0 flex-col items-center gap-0.5 truncate py-2 text-[10px] font-medium sm:text-[11px]", isActive(href) ? "text-forest" : "text-muted")}
          >
            <Icon className="size-5" />
            {label}
          </Link>
        ))}
      </nav>
    </>
  );
}
