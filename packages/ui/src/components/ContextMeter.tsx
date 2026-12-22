/**
 * Context usage, as a bar with the number beside it.
 *
 * ## Why this exists
 *
 * The header used to hold a `Usage` button that opened a second row of four numbers — and on a real window
 * (`img_23.png`) that row pushed Provider/Model/Thinking onto their own lines and left the button stranded at the
 * far right of a header that had become four rows tall. A disclosure that BREAKS the row it lives in is worse than
 * the density it was meant to relieve.
 *
 * Context usage is the one telemetry value that changes what a reader should do — near the limit the session is
 * about to compact, and anything queued will run against a thinned history. So it is shown, not disclosed: a bar,
 * the percentage, and a word when it is high. Cost is the other number worth a permanent place, because it is what
 * the run is spending; tokens and message count are lookups, and they live in the Session panel where they already
 * were.
 *
 * ## The rules this follows, and why each is explicit
 *
 * - **Never colour alone.** The bar's fill goes amber past the threshold, and the text beside it says
 *   `ctx 84% full`. `forced-colors` drops the fill; the words survive (DESIGN §9).
 * - **Never a fabricated zero.** `contextPercent === null` means Pi has not reported usage yet — that renders
 *   `ctx —` with NO bar. A 0%-full bar would be a false statement about a window nobody has measured, which is the
 *   same rule `formatContext` follows.
 * - **Never a silent 100 (issue #270).** Pi reports `estimate.tokens / contextWindow * 100` unbounded, and above 100
 *   is a real state: the session is carrying more than its model's window and a compaction is due. The fill is
 *   capped because a bar cannot draw 209%, and the LABEL states the overrun — `ctx 100% over by 110%` — so a capped
 *   figure is never mistaken for "exactly full". Both come from `contextReading`, which is the only place this value
 *   is bounded; the previous code clamped the fill and printed the raw number, so a row could draw a full bar and
 *   read `ctx 137%`.
 * - **`role="meter"`, not a div with a fill.** A meter is a gauge inside a known range, which is exactly what this
 *   is; the value is exposed to assistive tech once, by the element, rather than inferred from a width.
 */
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { ContextComposition } from "@pi-central/protocol";
import { CONTEXT_PRESSURE_PERCENT, contextReading, formatContext, formatContextPercent } from "../format.ts";

/**
 * Where the bar turns amber.
 *
 * Re-exported from `format.ts` rather than declared here: it used to be a private `CONTEXT_PRESSURE_PERCENT = 80`
 * beside `formatContext`'s own `80`, and the comment claimed the two "can never disagree". They were two literals in
 * two files, so nothing would have failed if one moved. There are three consumers now — the bar's fill, the label's
 * word `full`, and the rail's compact bar (#13) — and they share one value.
 */
export { CONTEXT_PRESSURE_PERCENT } from "../format.ts";

export function ContextMeter({
  percent,
  /** Shown beside the bar. `false` when the meter renders somewhere the label is already obvious. */
  showLabel = true,
}: {
  percent: number | null;
  showLabel?: boolean;
}) {
  /*
   * Unreported is NOT zero. A meter with an empty fill would say "you have a whole window free", which is a claim
   * about a measurement Pi has not made — and the reader would then be surprised by a compaction.
   */
  const { shown: clamped, overBy } = contextReading(percent);
  if (clamped === null) {
    return <span className="context-meter is-unknown">{formatContext(null)}</span>;
  }

  const full = clamped >= CONTEXT_PRESSURE_PERCENT;

  return (
    <span className={`context-meter${full ? " is-full" : ""}${overBy > 0 ? " is-over" : ""}`}>
      <span
        className="context-meter-track"
        role="meter"
        aria-valuenow={Math.round(clamped)}
        /*
         * The statement, not only the number. `aria-valuenow` is capped at 100 by the meter's own range, so a
         * session past its window would otherwise reach a screen reader as "100" — the same silent clamp the visible
         * label refuses (issue #270). Unset below the window, where the number alone is the whole fact.
         */
        {...(overBy > 0 ? { "aria-valuetext": formatContextPercent(percent) } : {})}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Context usage"
        /*
         * The fill is a child rather than a gradient on the track: a background on the meter element itself would
         * be replaced by `forced-colors`, and the reader would lose the shape as well as the colour.
         */
      >
        <span className="context-meter-fill" style={{ width: `${clamped}%` }} />
      </span>
      {/*
        The RAW reading is formatted here, not the clamped one. Formatting the clamped value is what made the number
        and the bar agree by accident while both hid the overrun: `formatContext` now states it from the same
        `contextReading` the fill uses (issue #270).
      */}
      {showLabel && <span className="context-meter-label mono">{formatContext(percent)}</span>}
    </span>
  );
}

/**
 * The same gauge, sized for a rail row (issue #13).
 *
 * ## Why a bar here and not the number
 *
 * The rail already prints `ctx 84% full` per row, and it was the thing the reader had to *read* to compare ten
 * sessions. A bar is magnitude: two rows whose fills differ by a third are distinguishable without reading either
 * number, and the comparison is what a fleet list is for.
 *
 * ## What changes, and what does not
 *
 * Only the SIZE. It is the same gauge — same clamp, same unknown case, same threshold from
 * `CONTEXT_PRESSURE_PERCENT`, same `role="meter"` with the value exposed once by the element — so the bar in the rail
 * and the bar in the header cannot disagree about how full a context is. The label is dropped because the percentage
 * is already on the row's own metrics line, and printing it twice in one row would be the density this rail was
 * cleared of in review.
 *
 * ## Why the accessibility name is per-row
 *
 * `aria-label="Context usage"` is right in a header with one meter. In a list of ten, ten identically-named meters
 * are indistinguishable to a screen-reader user tabbing through them, so the caller passes the session's name and
 * the element announces *whose* context it is.
 */
export function ContextBar({ percent, label }: { percent: number | null; label: string }) {
  /*
   * Unreported renders NOTHING, rather than an empty track.
   *
   * This is the one place the rail differs from the header, and the difference is about what the space means. In the
   * header, `ctx —` occupies the meter's slot so the surrounding chrome does not shift when a number arrives. In a
   * row, an empty track would read as "0% used" for a session nobody has measured — the fabricated zero the parent
   * component refuses — and a row per unmeasured session would each draw a bar that means nothing.
   */
  const { shown: clamped, overBy } = contextReading(percent);
  if (clamped === null) return null;

  const full = clamped >= CONTEXT_PRESSURE_PERCENT;

  return (
    <span
      className={`context-bar${full ? " is-full" : ""}${overBy > 0 ? " is-over" : ""}`}
      role="meter"
      aria-valuenow={Math.round(clamped)}
      {...(overBy > 0 ? { "aria-valuetext": formatContextPercent(percent) } : {})}
      aria-valuemin={0}
      aria-valuemax={100}
      /*
       * The accessible name says whose context it is; the TITLE carries the same sentence the row prints, so a label
       * clipped by a narrow rail is still readable. Both come from `formatContext`, so neither can drift.
       */
      aria-label={`Context usage for ${label}`}
      title={formatContext(percent)}
    >
      <span className="context-bar-fill" style={{ width: `${clamped}%` }} />
    </span>
  );
}

/**
 * The HUD's deterministic context gauge: twenty 5% tiles with a fixed green→amber→orange→red ramp.
 *
 * Tile colours belong to their POSITION, never to the current percentage: at 30% the first six tiles are
 * green/lime and the rest stay quiet, at 50% the amber midpoint appears, and at 90% the filled tiles reach
 * orange-red. A tile is whole or empty — the count rounds up to the next 5% step so any measured usage shows at
 * least one tile and pressure is never under-reported. Every tile has the same bordered box, so a filled tile and
 * an empty one read as the same size. Nothing animates or interpolates with the value. A hover/focus card shows
 * the estimated split of the context total (system prompt / tools / conversation), requested only when the card
 * opens.
 *
 * The text label still carries the percentage (and `full` / `over by` wording), the tiles expose
 * `role="meter"`, and forced-colours makes filled vs empty tiles structural rather than hue-only.
 */
const TILE_COUNT = 20;
const TILE_PERCENT = 5;

function formatTokenCount(value: number): string {
  return String(Math.max(0, Math.round(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function ContextTiles({
  percent,
  tokens,
  contextWindow,
  composition,
  compositionError,
  onRequestComposition,
  showLabel = true,
}: {
  percent: number | null;
  tokens?: number | null | undefined;
  contextWindow?: number | null | undefined;
  composition?: ContextComposition | undefined;
  compositionError?: string | undefined;
  onRequestComposition?: (() => void) | undefined;
  /** The HUD's dedicated context row drops the `ctx N%` text; the tiles and hover/ARIA carry the gauge. */
  showLabel?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const tooltipId = useId();
  const wrapperRef = useRef<HTMLSpanElement | null>(null);
  const { shown: clamped, overBy } = contextReading(percent);

  const request = () => {
    if (onRequestComposition === undefined) return;
    if (composition === undefined || (typeof tokens === "number" && composition.total !== tokens)) {
      onRequestComposition();
    }
  };
  const show = () => {
    setOpen(true);
    request();
  };
  const hide = () => setOpen(false);
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.stopPropagation();
    setOpen(false);
  };
  useEffect(() => {
    if (!open || clamped === null) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target !== null && wrapperRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, clamped]);

  if (clamped === null) {
    return <span className="context-tiles is-unknown">{showLabel ? formatContext(null) : "—"}</span>;
  }

  const tokenText =
    typeof tokens === "number" && Number.isFinite(tokens) ? formatTokenCount(tokens) : undefined;
  const windowText =
    typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0
      ? formatTokenCount(contextWindow)
      : undefined;
  const hasWindow = windowText !== undefined;
  const valueText = [
    formatContextPercent(percent),
    tokenText !== undefined ? `${tokenText}${windowText === undefined ? "" : ` / ${windowText}`} tokens` : undefined,
  ]
    .filter((part): part is string => part !== undefined)
    .join(" · ");
  const filledTiles = Math.min(TILE_COUNT, Math.max(0, Math.ceil(clamped / TILE_PERCENT)));
  const tiles = Array.from({ length: TILE_COUNT }, (_, index) => ({
    index,
    className: index < filledTiles ? "is-full" : "is-empty",
  }));

  return (
    <span
      ref={wrapperRef}
      className={`context-tiles${overBy > 0 ? " is-over" : ""}${clamped >= CONTEXT_PRESSURE_PERCENT ? " is-full" : ""}`}
      onPointerEnter={show}
      onPointerLeave={hide}
      onFocus={show}
      onBlur={hide}
      onKeyDown={onKeyDown}
    >
      <span
        className="context-tiles-track"
        role="meter"
        tabIndex={0}
        aria-valuenow={Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Context usage"
        aria-valuetext={valueText}
        aria-describedby={open ? tooltipId : undefined}
      >
        {tiles.map(({ index, className }) => (
          <span
            key={index}
            className={`context-tile ${className}`}
            style={{ "--tile-color": `var(--ctx-tile-${index})` } as CSSProperties}
          />
        ))}
      </span>
      {showLabel && <span className="context-meter-label mono">{formatContext(percent)}</span>}
      {open && (
        <span id={tooltipId} className="context-composition" role="tooltip">
          <span className="context-composition-title">Context composition (estimated)</span>
          {composition !== undefined ? (
            <>
              <span className="context-composition-row">
                <span>System prompt</span>
                <span className="mono">~{formatTokenCount(composition.systemPrompt)}</span>
              </span>
              <span className="context-composition-row">
                <span>Tools</span>
                <span className="mono">~{formatTokenCount(composition.tools)}</span>
              </span>
              <span className="context-composition-row">
                <span>Conversation</span>
                <span className="mono">~{formatTokenCount(composition.conversation)}</span>
              </span>
              <span className="context-composition-row context-composition-total">
                <span>Total</span>
                <span className="mono">
                  {formatTokenCount(composition.total)}
                  {hasWindow ? ` / ${windowText}` : ""} tokens
                </span>
              </span>
            </>
          ) : compositionError !== undefined ? (
            <span className="context-composition-status">{compositionError}</span>
          ) : onRequestComposition === undefined ? (
            <span className="context-composition-status">Composition is unavailable from this orchestrator.</span>
          ) : (
            <span className="context-composition-status">Reading context composition…</span>
          )}
        </span>
      )}
    </span>
  );
}
