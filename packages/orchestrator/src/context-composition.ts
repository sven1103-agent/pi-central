/**
 * The estimated split of a session's context into system prompt, tool declarations, and conversation.
 *
 * Pi's RPC surface exposes one context total, not the parts. The parts travel in its session messages: a
 * replayed system message carries prompt content, named prompt sections and active tool declarations
 * (tools added/removed over the session), followed by conversation messages. This module replays those
 * messages the same way Pi's own context estimator does and applies its chars/4 heuristic, then scales the
 * parts to Pi's reported total so the three rows always add up to the total shown to the reader.
 *
 * Everything here is an ESTIMATE and the payload says so. It is not a claim that the provider billed those
 * exact token counts for each part; it is the best split available without a Pi-side API change.
 */
import type { ContextComposition } from "@pi-central/protocol";

const ESTIMATED_IMAGE_CHARS = 4800;

type Obj = Record<string, unknown>;

function asObject(value: unknown): Obj | undefined {
  return typeof value === "object" && value !== null ? (value as Obj) : undefined;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    const b = asObject(block);
    if (b !== undefined && b.type === "text" && typeof b.text === "string") parts.push(b.text);
  }
  return parts.join("\n");
}

function contentChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content) {
    const b = asObject(block);
    if (b === undefined) continue;
    if (b.type === "text" && typeof b.text === "string") chars += b.text.length;
    else if (b.type === "image") chars += ESTIMATED_IMAGE_CHARS;
  }
  return chars;
}

/** The chars/4 estimate Pi uses for one non-system message. */
function messageTokens(message: Obj): number {
  const role = typeof message.role === "string" ? message.role : "";
  switch (role) {
    case "user":
    case "custom":
    case "toolResult":
      return Math.ceil(contentChars(message.content) / 4);
    case "assistant": {
      let chars = 0;
      const blocks = Array.isArray(message.content) ? message.content : [];
      for (const block of blocks) {
        const b = asObject(block);
        if (b === undefined) continue;
        if (b.type === "text" && typeof b.text === "string") chars += b.text.length;
        else if (b.type === "thinking" && typeof b.thinking === "string") chars += b.thinking.length;
        else if (b.type === "toolCall") {
          const name = typeof b.name === "string" ? b.name : "";
          const args = JSON.stringify(b.arguments ?? {}) ?? "";
          chars += name.length + args.length;
        }
      }
      return Math.ceil(chars / 4);
    }
    case "bashExecution": {
      const command = typeof message.command === "string" ? message.command : "";
      const output = typeof message.output === "string" ? message.output : "";
      return Math.ceil((command.length + output.length) / 4);
    }
    case "branchSummary":
    case "compactionSummary": {
      const summary = typeof message.summary === "string" ? message.summary : "";
      return Math.ceil(summary.length / 4);
    }
    default:
      return 0;
  }
}

/** Raw, unscaled estimate of the three parts from Pi's projected messages. */
export function estimateContextParts(messages: readonly unknown[]): {
  systemPrompt: number;
  tools: number;
  conversation: number;
} {
  const promptParts: string[] = [];
  const sections = new Map<string, string>();
  const tools = new Map<string, unknown>();

  for (const raw of messages) {
    const message = asObject(raw);
    if (message === undefined || message.role !== "system") continue;
    const text = contentText(message.content);
    if (text.length > 0) promptParts.push(text);
    const messageSections = asObject(message.sections);
    if (messageSections !== undefined) {
      for (const [name, value] of Object.entries(messageSections)) {
        if (value === null) sections.delete(name);
        else if (typeof value === "string") sections.set(name, value);
        else if (value !== undefined) sections.set(name, String(value));
      }
    }
    if (Array.isArray(message.toolsRemoved)) {
      for (const tool of message.toolsRemoved) {
        const name = asObject(tool)?.name;
        if (typeof name === "string") tools.delete(name);
      }
    }
    if (Array.isArray(message.toolsAdded)) {
      for (const tool of message.toolsAdded) {
        const name = asObject(tool)?.name;
        if (typeof name === "string") tools.set(name, tool);
      }
    }
  }

  const promptChars =
    promptParts.join("\n\n").length + [...sections.values()].reduce((total, value) => total + value.length, 0);
  const toolsChars = tools.size > 0 ? (JSON.stringify([...tools.values()]) ?? "").length : 0;
  let conversation = 0;
  for (const raw of messages) {
    const message = asObject(raw);
    if (message === undefined || message.role === "system") continue;
    conversation += messageTokens(message);
  }
  return {
    systemPrompt: Math.ceil(promptChars / 4),
    tools: Math.ceil(toolsChars / 4),
    conversation,
  };
}

/**
 * Scale an estimate's parts to Pi's reported total, putting the rounding remainder on the largest part.
 *
 * When Pi has no total (unknown context), the raw estimate is its own total. The result always sums to
 * `total`, so the hover rows cannot visibly disagree with the figure beside the meter.
 */
export function contextCompositionFor(
  messages: readonly unknown[],
  reportedTotal: number | null | undefined,
): ContextComposition {
  const parts = estimateContextParts(messages);
  const rawTotal = parts.systemPrompt + parts.tools + parts.conversation;
  const target =
    typeof reportedTotal === "number" && Number.isFinite(reportedTotal) && reportedTotal > 0
      ? Math.round(reportedTotal)
      : rawTotal;
  if (rawTotal <= 0 || target <= 0) {
    return { systemPrompt: 0, tools: 0, conversation: Math.max(0, target), total: Math.max(0, target), estimated: true };
  }
  const scaled: [number, number, number] = [
    Math.round((parts.systemPrompt * target) / rawTotal),
    Math.round((parts.tools * target) / rawTotal),
    Math.round((parts.conversation * target) / rawTotal),
  ];
  const difference = target - (scaled[0] + scaled[1] + scaled[2]);
  const largest = parts.systemPrompt >= parts.tools && parts.systemPrompt >= parts.conversation
    ? 0
    : parts.tools >= parts.conversation
      ? 1
      : 2;
  scaled[largest] += difference;
  return {
    systemPrompt: Math.max(0, scaled[0]),
    tools: Math.max(0, scaled[1]),
    conversation: Math.max(0, scaled[2]),
    total: target,
    estimated: true,
  };
}
