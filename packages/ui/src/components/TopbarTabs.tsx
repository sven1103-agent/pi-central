/**
 * The topbar session tabs: a stable quick-switch strip over the sessions the reader has open.
 *
 * Tabs are navigation, not lifecycle. The close control only removes a tab from this strip; the session remains in the
 * rail and can be reopened. Destructive actions stay in the HUD menu and the overview sheet.
 */
import { useEffect, useRef, useState } from "react";

export interface TopbarTab {
  path: string;
  label: string;
  /** The human state word (`idle`, `running`, `needs you`, `stopped`, …), used as text and for tone. */
  stateWord: string;
  /** Raw wire state, for the dot tone. */
  state: string;
  scratch?: boolean | undefined;
}

/** The state family drives the dot colour; the state WORD is always in the accessible name as well. */
function toneOf(state: string): string {
  switch (state) {
    case "awaiting-approval":
      return "needs";
    case "failed":
      return "failed";
    case "streaming":
    case "starting":
      return "running";
    case "idle":
      return "idle";
    default:
      return "stopped";
  }
}

export function TopbarTabs({
  tabs,
  activePath,
  onSelect,
  onClose,
}: {
  tabs: readonly TopbarTab[];
  activePath: string | undefined;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target === null) return;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setMenuOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  if (tabs.length === 0) return <nav className="session-tabs is-empty" aria-label="Open sessions" />;

  return (
    <nav className="session-tabs" aria-label="Open sessions">
      <div className="session-tabs-track">
        {tabs.map((tab) => {
          const active = tab.path === activePath;
          return (
            <div key={tab.path} className={`session-tab${active ? " is-active" : ""}`}>
              <button
                type="button"
                className="session-tab-main"
                aria-current={active ? "true" : undefined}
                aria-label={`${tab.label}, ${tab.stateWord}${active ? ", active" : ""}`}
                title={`${tab.label} · ${tab.stateWord}`}
                onClick={() => onSelect(tab.path)}
              >
                <span className={`session-tab-dot tone-${toneOf(tab.state)}`} aria-hidden="true" />
                <span className="session-tab-label">{tab.label}</span>
              </button>
              <button
                type="button"
                className="session-tab-close"
                aria-label={`Close tab: ${tab.label}`}
                title="Remove from tabs. The session stays in the rail."
                onClick={() => onClose(tab.path)}
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
          );
        })}
      </div>
      {tabs.length > 1 && (
        <div className="session-tabs-overflow">
          <button
            ref={triggerRef}
            type="button"
            className="session-tabs-more"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`All open tabs (${tabs.length})`}
            title="All open tabs"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span aria-hidden="true">▾</span>
          </button>
          {menuOpen && (
            <div ref={menuRef} className="session-tabs-menu" role="menu" aria-label="All open tabs">
              {tabs.map((tab) => (
                <button
                  key={tab.path}
                  type="button"
                  role="menuitem"
                  className={`session-tabs-menu-item${tab.path === activePath ? " is-active" : ""}`}
                  onClick={() => {
                    onSelect(tab.path);
                    setMenuOpen(false);
                  }}
                >
                  <span className={`session-tab-dot tone-${toneOf(tab.state)}`} aria-hidden="true" />
                  <span className="session-tabs-menu-label">{tab.label}</span>
                  <span className="session-tabs-menu-state">{tab.stateWord}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </nav>
  );
}
