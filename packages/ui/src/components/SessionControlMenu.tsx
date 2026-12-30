/**
 * The session controls menu: one control-wheel button in the HUD corner opening a context menu of the session's
 * lifecycle and context/resource actions, each with its icon and its full label.
 *
 * The previous icon-only corner bar showed only a subset and an icon alone made the reader hover to find out what it
 * did. A menu keeps the HUD corner to one control while giving every action its word: Stop/Resume/Retry, Compact
 * context, Forget and Delete transcript. `sessionControlsFor`
 * still decides which actions exist for the session's state and capabilities, so the menu, the Session panel and the
 * composer cannot disagree about availability.
 */
import { useEffect, useId, useRef, useState } from "react";
import type { LiveSession } from "@pi-central/protocol";
import { sessionControlsFor } from "./Inspector.tsx";
import { ControlIcon, type SessionControlCaps } from "./SessionControlBar.tsx";
import { NavIcon } from "./NavIcons.tsx";

export function SessionControlMenu({
  session,
  onStop,
  onStopAndDelete,
  onResume,
  onRetry,
  retryAvailable = true,
  onForget,
  onDelete,
  onCompact,
  onNewInDirectory,
}: { session: LiveSession; onNewInDirectory?: ((cwd: string) => void) | undefined } & SessionControlCaps) {
  const controls = sessionControlsFor(session, {
    ...(onStop === undefined ? {} : { onStop }),
    ...(onStopAndDelete === undefined ? {} : { onStopAndDelete }),
    ...(onResume === undefined ? {} : { onResume }),
    ...(onRetry === undefined ? {} : { onRetry }),
    retryAvailable,
    ...(onForget === undefined ? {} : { onForget }),
    ...(onDelete === undefined ? {} : { onDelete }),
    ...(onCompact === undefined ? {} : { onCompact }),
  });
  const newSessionAction =
    session.scratch === false && session.cwd !== undefined && onNewInDirectory !== undefined
      ? {
          key: "new-in-directory",
          label: "New session here",
          title: `Start a new session in ${session.cwd}`,
          onSelect: () => onNewInDirectory(session.cwd),
        }
      : undefined;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target === null) return;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close(true);
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
      if (items.length === 0) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement as HTMLElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = current === -1 ? (step === 1 ? 0 : items.length - 1) : (current + step + items.length) % items.length;
      items[next]?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)');
    first?.focus();
  }, [open]);

  if (controls.length === 0 && newSessionAction === undefined) return null;

  return (
    <div className="session-control-menu">
      <button
        ref={triggerRef}
        type="button"
        className="hud-controls-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="Session controls"
        title="Session controls"
        onClick={() => setOpen((was) => !was)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        <NavIcon name="settings" />
      </button>

      {open && (
        <div ref={menuRef} id={menuId} className="session-control-menu-list" role="menu" aria-label="Session controls">
          {controls.map((control) => (
            <button
              key={control.key}
              type="button"
              role="menuitem"
              className={`session-control-menu-item${control.danger === true ? " is-danger" : ""}`}
              title={control.title}
              disabled={control.disabled === true}
              onClick={() => {
                control.onSelect();
                close(true);
              }}
            >
              <span className="session-control-menu-icon" aria-hidden="true">
                <ControlIcon control={control.key} />
              </span>
              <span className="session-control-menu-label">{control.label}</span>
            </button>
          ))}
          {newSessionAction !== undefined && (
            <>
              <div className="session-control-menu-separator" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="session-control-menu-item"
                title={newSessionAction.title}
                onClick={() => {
                  newSessionAction.onSelect();
                  close(true);
                }}
              >
                <span className="session-control-menu-icon" aria-hidden="true">
                  <ControlIcon control={newSessionAction.key} />
                </span>
                <span className="session-control-menu-label">{newSessionAction.label}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
