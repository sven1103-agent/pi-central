/**
 * The model and reasoning trigger that lives at the right of the canopy.
 *
 * One compact button opens a non-modal popover containing the existing model and thinking pickers. The trigger shows
 * the current model and thinking level as a readout, while the popover owns the actual controls: reusing
 * `ModelPicker` and `ThinkingPicker` keeps the scoped catalogue, per-model thinking levels, error/retry states and
 * "applies to the next turn" copy in the places that already decide them.
 *
 * The popover is not modal and has no backdrop; it closes on Escape (returning focus to the trigger) or an outside
 * pointer press. Focus moves into the popover when it opens so keyboard readers land on the first control.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { LiveSession, ModelOption } from "@pi-central/protocol";
import { shortModelName, truncateMiddle } from "../format.ts";
import type { ModelScope } from "../model-scope.ts";
import { modelChangeTiming, modelControlUsable } from "../store.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { ThinkingPicker } from "./ThinkingPicker.tsx";

const TRIGGER_MODEL_MAX = 32;

export interface CanopyModelControlProps {
  session: LiveSession;
  models: ModelOption[] | undefined;
  modelError: string | undefined;
  onRequestModels: () => void;
  onSelectModel: (provider: string, modelId: string) => void;
  scope: ModelScope;
  onManageModels: (trigger: HTMLElement) => void;
  thinking: { levels: string[] | undefined; error: string | undefined };
  onRequestThinkingLevels: () => void;
  onSelectThinkingLevel: (level: string) => void;
}

export function CanopyModelControl({
  session,
  models,
  modelError,
  onRequestModels,
  onSelectModel,
  scope,
  onManageModels,
  thinking,
  onRequestThinkingLevels,
  onSelectThinkingLevel,
}: CanopyModelControlProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();
  const usable = modelControlUsable(session);

  // Pi's display name for this session's model, carried on the snapshot from get_state: it is present from the
  // first frame and does not depend on the model catalogue, so a page reload cannot flip the label from the raw id
  // to a catalogue name. Fall back to the raw id only for an orchestrator that does not report a name; the selection
  // menu still shows the catalogue's full display names.
  const overviewModelLabel = shortModelName(session.modelName ?? session.model ?? "—");
  const modelLabel = truncateMiddle(overviewModelLabel, TRIGGER_MODEL_MAX);
  const level = session.thinkingLevel ?? "—";
  const timing = modelChangeTiming(session);

  // A popover cannot remain open once the session has no process to act on. Closing it releases focus rather than
  // leaving a control that could only fail behind.
  useEffect(() => {
    if (!usable) setOpen(false);
  }, [usable]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    const first = popoverRef.current?.querySelector<HTMLElement>("select, button");
    first?.focus();
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.stopPropagation();
    setOpen(false);
    triggerRef.current?.focus();
  };

  const summary = `${overviewModelLabel}, reasoning ${level}`;
  const disabledReason =
    session.state === "starting"
      ? "available once the session has started"
      : "available once the session is resumed";

  return (
    <div className="canopy-model" onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="canopy-model-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={
          usable
            ? `Model and reasoning: ${summary}. Change model or reasoning level`
            : `Model and reasoning: ${summary}. Unavailable — ${disabledReason}`
        }
        title={
          usable
            ? `${summary} — change model or reasoning level`
            : `${summary} — ${disabledReason}`
        }
        disabled={!usable}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="canopy-model-name">{modelLabel}</span>
        <span className="canopy-model-sep" aria-hidden="true">·</span>
        <span className="canopy-model-level">{level}</span>
        <svg
          className="canopy-model-chevron"
          viewBox="0 0 12 12"
          width={10}
          height={10}
          aria-hidden="true"
          focusable="false"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M2.5 4.5 6 8l3.5-3.5" />
        </svg>
      </button>

      {open && (
        <div
          ref={popoverRef}
          id={popoverId}
          className="canopy-popover"
          role="dialog"
          aria-label="Model and reasoning"
        >
          <h3 className="canopy-popover-title">Model and reasoning</h3>
          <div className="picker picker-grid canopy-picker">
            <ModelPicker
              session={session}
              models={models}
              error={modelError}
              onRequest={onRequestModels}
              onSelect={onSelectModel}
              scope={scope}
              onManageModels={onManageModels}
              thinking={
                <ThinkingPicker
                  session={session}
                  levels={thinking.levels}
                  error={thinking.error}
                  onRequest={onRequestThinkingLevels}
                  onSelect={onSelectThinkingLevel}
                />
              }
            />
          </div>
          {timing !== "" && <p className="canopy-popover-note">{timing}</p>}
        </div>
      )}
    </div>
  );
}
