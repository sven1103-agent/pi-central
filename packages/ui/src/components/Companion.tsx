/**
 * One companion card in the horizontal margins beside the transcript.
 *
 * Wide windows show the card as a sticky margin note. When the transcript container is too narrow for margins, the
 * same component becomes an edge tab that reveals the card on hover, focus, or a click that pins it. It never pushes
 * the reading column down, so controls cannot squeeze the conversation.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";

export function toneOf(stateWord: string): "ok" | "busy" | "attention" | "bad" | "idle" {
  switch (stateWord) {
    case "idle":
      return "ok";
    case "working":
    case "starting":
      return "busy";
    case "needs you":
      return "attention";
    case "failed":
      return "bad";
    case "stopped":
    case "registered":
      return "idle";
    default:
      return "idle";
  }
}

export function shortContext(label: string): string {
  const withoutPrefix = label.replace(/^ctx\s*/, "").replace(/\s*full$/, "");
  return withoutPrefix.replace(/\s*over by \d+%$/, " over");
}

export function Companion({
  side,
  label,
  tab,
  pinned,
  onPinned,
  children,
}: {
  side: "leading" | "trailing";
  /** Accessible name for the tab: what opening it reveals, in one phrase. */
  label: string;
  /** The resting mark on the edge tab. */
  tab: React.ReactNode;
  pinned: boolean;
  onPinned: (pinned: boolean) => void;
  /** The card content — the same element rendered in both frames. */
  children: React.ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [focusedWithin, setFocusedWithin] = useState(false);
  const open = pinned || hovered || focusedWithin;
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);

  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const enter = useCallback(() => {
    if (closeTimer.current !== undefined) clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
    setHovered(true);
  }, []);
  const leave = useCallback(() => {
    if (closeTimer.current !== undefined) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setHovered(false), 220);
  }, []);
  useEffect(
    () => () => {
      if (closeTimer.current !== undefined) clearTimeout(closeTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!open || !pinned) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setHovered(false);
      setFocusedWithin(false);
      onPinned(false);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [open, pinned, onPinned]);

  return (
    <aside
      className={`companion companion-${side}${open ? " is-open" : ""}${pinned ? " is-pinned" : ""}`}
      aria-label={label}
      onPointerEnter={enter}
      onPointerLeave={leave}
      onFocus={(event) => {
        if ((event.target as HTMLElement).classList?.contains("companion-tab")) return;
        setFocusedWithin(true);
      }}
      onFocusCapture={() => {
        const panel = panelRef.current;
        if (panel !== null && panel.scrollLeft !== 0) panel.scrollLeft = 0;
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setFocusedWithin(false);
      }}
    >
      <button
        type="button"
        className="companion-tab"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={label}
        title={`${label}\n${pinned ? "Click to unpin" : "Hover to peek, click to pin"}`}
        onClick={() => {
          const next = !pinned;
          onPinned(next);
          if (!next) {
            setHovered(false);
            setFocusedWithin(false);
          }
        }}
      >
        {tab}
      </button>
      <div className="companion-panel" id={panelId} ref={panelRef}>
        <div className="transcript-header">{children}</div>
      </div>
    </aside>
  );
}
