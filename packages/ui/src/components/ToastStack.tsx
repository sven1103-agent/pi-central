/**
 * The app's notice surface: a toast stack in the corner, not a strip in the page flow.
 *
 * ## Why a toast instead of the old in-flow strip
 *
 * The strip rendered only `errors[0]` in the `.app` grid, above the shell. A second error was
 * invisible until the first was dismissed, and every arrival pushed the whole workspace down.
 * A reader who was mid-sentence saw the transcript jump because an unrelated request failed.
 *
 * A fixed stack shows as many notices as the cap allows at once, leaves the layout untouched,
 * and closes each one by its own id — so a notice arriving while a dismissal is under way cannot
 * change which one the click removes.
 *
 * ## Placement is measured, not guessed
 *
 * The composer changes height, the panel can be a side column or a full-width sheet, and the
 * activity bar can narrow in reading focus. A single CSS offset cannot describe those layouts.
 * The stack measures its actual obstacles after render and whenever they resize or mount. It
 * stays above the composer, clears a side panel and activity bar, and yields vertically to a
 * full-width panel sheet. A modal backdrop wins over the stack.
 *
 * ## What a toast says, and what it refuses to say
 *
 * It shows the REASON (the first line), the repetition count when the same refusal arrived more
 * than once, and how many detail lines were withheld. The complete message remains copyable.
 * Reading a wall of provider chatter aloud is hostile, so only the reason enters an alert.
 *
 * `role="alert"` for an error and `role="status"` for anything quieter follows DESIGN.md §9: an
 * error interrupts once, and the reader can close it. It is never a live region that repeats.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { CopyButton } from "./CopyButton.tsx";
import { noticeReason, type Notice } from "../notice.ts";

/** How many toasts to draw at once. The rest stay in the model and appear as ones above are closed. */
const VISIBLE_LIMIT = 4;
const GAP = 16;

interface StackGeometry {
  top: number;
  right: number;
  width: number;
  maxHeight: number;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function initialGeometry(): StackGeometry {
  const width = typeof window === "undefined" ? 1440 : window.innerWidth;
  const height = typeof window === "undefined" ? 900 : window.innerHeight;
  return {
    top: 60,
    right: GAP,
    width: Math.max(0, Math.min(360, width - 2 * GAP)),
    maxHeight: Math.max(0, height - 120),
  };
}

function sameGeometry(a: StackGeometry | null, b: StackGeometry | null): boolean {
  if (a === null || b === null) return a === b;
  return a.top === b.top && a.right === b.right && a.width === b.width && a.maxHeight === b.maxHeight;
}

export function ToastStack({
  notices,
  onDismiss,
  onDismissAll,
  hiddenByModal = false,
}: {
  notices: readonly Notice[];
  onDismiss: (id: string) => void;
  /** Present only when there is more than one notice in the state. */
  onDismissAll?: (() => void) | undefined;
  /** A shell-owned modal owns the window; do not paint notices over its controls. */
  hiddenByModal?: boolean;
}) {
  const [geometry, setGeometry] = useState<StackGeometry | null>(initialGeometry);
  const mounted = useRef(false);
  const measureRef = useRef<(() => void) | undefined>(undefined);

  useLayoutEffect(() => {
    if (notices.length === 0 || hiddenByModal) {
      mounted.current = false;
      measureRef.current = undefined;
      return undefined;
    }
    if (typeof window === "undefined" || typeof document === "undefined") return undefined;
    mounted.current = true;
    const observed = new Set<Element>();
    const resizeObserver = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    const mutationObserver = typeof MutationObserver === "undefined" ? undefined : new MutationObserver(() => {
      watch();
      measure();
    });

    function visible(selector: string): { element: Element; rect: Rect } | undefined {
      const element = document.querySelector(selector);
      if (element === null) return undefined;
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      if (rect.width <= 0 || rect.height <= 0 || style.display === "none" || style.visibility === "hidden") {
        return undefined;
      }
      return {
        element,
        rect: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
      };
    }

    function watch() {
      if (resizeObserver === undefined) return;
      for (const selector of [".app", ".topbar", ".direct-banner", ".update-banner", ".panel", ".navrail-right", ".transcript-footer"]) {
        const element = document.querySelector(selector);
        if (element !== null && !observed.has(element)) {
          observed.add(element);
          resizeObserver.observe(element);
        }
      }
    }

    function measure() {
      if (!mounted.current) return;
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      if (visible(".modal-backdrop") !== undefined) {
        setGeometry((current) => (current === null ? current : null));
        return;
      }

      const topbar = visible(".topbar");
      const directBanner = visible(".direct-banner");
      const updateBanner = visible(".update-banner");
      const top = Math.max(
        GAP,
        44,
        topbar?.rect.bottom ?? 0,
        directBanner?.rect.bottom ?? 0,
        updateBanner?.rect.bottom ?? 0,
      ) + GAP;
      const panel = visible(".panel");
      const rightBar = visible(".navrail-right");
      const composer = visible(".transcript-footer");
      // Below 1024 the panel is a sheet, not a side column. Its top edge is a vertical obstacle.
      const sidePanel = panel !== undefined && viewportWidth >= 1024;
      const horizontalObstacle = sidePanel ? panel : rightBar;
      const right = horizontalObstacle === undefined
        ? GAP
        : Math.max(GAP, viewportWidth - horizontalObstacle.rect.left + GAP);
      const width = Math.max(0, Math.min(360, viewportWidth - right - GAP));
      let bottom = viewportHeight - GAP;
      if (composer !== undefined) bottom = Math.min(bottom, composer.rect.top - GAP);
      if (panel !== undefined && !sidePanel) bottom = Math.min(bottom, panel.rect.top - GAP);
      const next = { top, right, width, maxHeight: Math.max(0, bottom - top) };
      setGeometry((current) => (sameGeometry(current, next) ? current : next));
    }

    measureRef.current = measure;
    watch();
    measure();
    mutationObserver?.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", measure);
    return () => {
      mounted.current = false;
      measureRef.current = undefined;
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [hiddenByModal, notices.length]);

  useLayoutEffect(() => {
    measureRef.current?.();
  }, [notices]);

  if (notices.length === 0 || hiddenByModal || geometry === null) return null;
  const visibleNotices = notices.slice(0, VISIBLE_LIMIT);
  const hiddenCount = notices.length - visibleNotices.length;
  return (
    <div
      className="toasts"
      aria-label="Notifications"
      style={{
        top: geometry.top,
        right: geometry.right,
        width: geometry.width,
        maxHeight: geometry.maxHeight,
      }}
    >
      {onDismissAll !== undefined && notices.length > 1 && (
        <button type="button" className="toasts-dismiss-all" onClick={onDismissAll}>
          Dismiss all
        </button>
      )}
      {visibleNotices.map((notice) => (
        <NoticeToast key={notice.id} notice={notice} onDismiss={() => onDismiss(notice.id)} />
      ))}
      {hiddenCount > 0 && (
        <p className="toasts-more">
          +{hiddenCount} more notice{hiddenCount === 1 ? "" : "s"}
        </p>
      )}
    </div>
  );
}

export function NoticeToast({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  const { reason, detailLines } = noticeReason(notice.message);
  const severityClass =
    notice.severity === "error" ? "toast-error" : notice.severity === "warning" ? "toast-warn" : "toast-info";
  return (
    <div
      className={`toast ${severityClass}`}
      role={notice.severity === "error" ? "alert" : "status"}
    >
      <div className="toast-body">
        <p className="toast-reason">
          {reason}
          {notice.count > 1 && <span className="toast-count"> ×{notice.count}</span>}
        </p>
        <div className="toast-actions">
          {detailLines > 0 && (
            <p className="toast-detail">
              +{detailLines} more line{detailLines === 1 ? "" : "s"}
            </p>
          )}
          <CopyButton text={notice.message} label="notice" />
        </div>
      </div>
      <button type="button" className="toast-close" aria-label="Dismiss notice" title="Dismiss" onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}
