/**
 * The session's model and thinking fields, without a popover or layout of their own.
 *
 * Shared by the HUD's `CanopyModelControl` popover and the first-prompt strip in the composer. Both
 * need the same scoped catalogue, per-model thinking levels, error/retry states and Pi-reported values,
 * so the wiring lives here rather than being duplicated at the two surfaces that offer the choice.
 */
import type { LiveSession, ModelOption } from "@pi-central/protocol";
import type { ModelScope } from "../model-scope.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { ThinkingPicker } from "./ThinkingPicker.tsx";

export interface ModelChoicesProps {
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

export function ModelChoices({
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
}: ModelChoicesProps) {
  return (
    <div className="picker picker-grid">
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
  );
}
