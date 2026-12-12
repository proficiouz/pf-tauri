import type { ReactNode } from "react";
import type { Route } from "@/App";

type Props = {
  route: Route;
  collapsed: boolean;
  onToggle: () => void;
  onNavigate: (route: Route) => void;
};

type NavId = "dashboard" | "exams" | "history" | "profile" | "settings";

function icon(path: ReactNode) {
  return (
    <svg
      width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      className="shrink-0"
    >
      {path}
    </svg>
  );
}

const NAV: Array<{ id: NavId; label: string; hint: string; icon: ReactNode }> = [
  {
    id: "dashboard",
    label: "Dashboard",
    hint: "Overview",
    icon: icon(
      <>
        <rect width="7" height="9" x="3" y="3" rx="1" />
        <rect width="7" height="5" x="14" y="3" rx="1" />
        <rect width="7" height="9" x="14" y="12" rx="1" />
        <rect width="7" height="5" x="3" y="16" rx="1" />
      </>,
    ),
  },
  {
    id: "exams",
    label: "Exams",
    hint: "Assigned tests",
    icon: icon(
      <>
        <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
        <path d="M14 2v4a2 2 0 0 0 2 2h4" />
        <path d="m9 15 2 2 4-4" />
      </>,
    ),
  },
  {
    id: "history",
    label: "History",
    hint: "Past attempts",
    icon: icon(
      <>
        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
        <path d="M12 7v5l4 2" />
      </>,
    ),
  },
  {
    id: "profile",
    label: "Profile",
    hint: "Account",
    icon: icon(
      <>
        <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
        <circle cx="12" cy="7" r="4" />
      </>,
    ),
  },
  {
    id: "settings",
    label: "Settings",
    hint: "Prefs & connection",
    icon: icon(
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82V9a1.65 1.65 0 0 0 1-1.51H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0 1.82-.33H9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </>,
    ),
  },
];

/**
 * Website AppSidebar pattern: periwinkle field, 2px ink right border,
 * pill nav — active item is an ink pill with a yellow icon. No user card —
 * Profile page is the single account destination.
 */
export default function Sidebar({ route, collapsed, onToggle, onNavigate }: Props) {
  return (
    <aside
      className={`flex h-full shrink-0 flex-col border-r-2 border-fg bg-bg transition-[width] duration-200 ease-out ${
        collapsed ? "w-[76px]" : "w-64"
      }`}
    >
      {/* Brand */}
      <div
        className={`relative flex h-16 shrink-0 items-center border-b border-border ${
          collapsed ? "justify-center px-2" : "gap-2.5 px-5"
        }`}
      >
        <div
          aria-hidden
          className="pointer-events-none absolute -top-10 left-0 h-24 w-40 rounded-full bg-brand/10 blur-2xl"
        />
        <img
          src="/brand/proficio-mark-navy.svg"
          alt="Proficio"
          className="relative h-9 w-9 shrink-0"
          draggable={false}
        />
        {!collapsed && (
          <div className="relative min-w-0 leading-tight">
            <p className="truncate text-lg font-extrabold tracking-tight text-fg">
              Proficio<span className="text-highlight">.</span>
            </p>
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-fg-muted">
              Exam client
            </p>
          </div>
        )}
      </div>

      {/* Nav */}
      <nav className="flex-1 space-y-1 overflow-y-auto p-3" aria-label="Main">
        {NAV.map((item) => {
          const active = route === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={active ? "page" : undefined}
              aria-label={collapsed ? `${item.label} — ${item.hint}` : undefined}
              title={collapsed ? `${item.label} — ${item.hint}` : undefined}
              className={`group relative flex w-full items-center gap-3 rounded-full px-3 py-2 text-left text-sm font-medium transition-all duration-200 ${
                collapsed ? "justify-center px-2" : ""
              } ${
                active
                  ? "bg-fg text-surface"
                  : "text-fg-muted hover:translate-x-0.5 hover:bg-surface-hover hover:text-fg"
              }`}
            >
              <span
                aria-hidden
                className={`absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-brand transition-all duration-200 ${
                  active ? "opacity-100" : "opacity-0 group-hover:opacity-40"
                }`}
              />
              <span className={active ? "text-highlight" : "transition-transform duration-200 group-hover:scale-110"}>
                {item.icon}
              </span>
              {!collapsed && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Footer: collapse control */}
      <div className={`flex shrink-0 items-center gap-2 border-t border-border py-3 ${collapsed ? "justify-center px-2" : "justify-between px-5"}`}>
        {!collapsed && (
          <p className="truncate text-xs text-fg-subtle">Proficio Exam</p>
        )}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand" : "Collapse"}
          className="grid h-8 w-8 place-items-center rounded-full text-fg-muted transition hover:bg-surface-hover hover:text-fg"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {collapsed ? <path d="m9 18 6-6-6-6" /> : <path d="m15 18-6-6 6-6" />}
          </svg>
        </button>
      </div>
    </aside>
  );
}
