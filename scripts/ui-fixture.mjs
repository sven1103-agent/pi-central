/**
 * Orchestrator events that put the UI into a named state, for looking at the UI without a server.
 *
 * ## Why a registry rather than another harness
 *
 * A box cannot bind a port (C25), so the documented loop is: build `packages/ui/dist`, serve it to
 * Playwright by request interception, and fake the socket. The Playwright half is ten lines and lives in
 * `AGENTS.md`; the half that is tedious to retype is the EVENTS — and retyped events drift, so a review
 * of "the rail" would be of a fixture nobody else can reproduce.
 *
 * Each entry is the list an orchestrator would send, in order, immediately after `hello`. `snapshot`
 * first, because the shell renders only after one, and the page asks for preferences as it boots.
 *
 * ## What this deliberately is not
 *
 * Not a component test: `packages/ui/test/` asserts behaviour against `styles.css` and the DOM, and that
 * is where a claim has to end up. Not shipped: nothing imports it outside a review, and it is not in the
 * package's `files`. `scripts/render-session-html.mjs` and `scripts/render-calm-preview.mjs` render one
 * component to a file; this feeds the whole app, so a state that needs the rail, the header and the panel
 * to agree can be seen as they actually compose.
 *
 * ## Adding a state
 *
 * Add an entry with the events a real orchestrator sends for it, and keep it MINIMAL: a state that shows
 * everything reviews nothing. A session that needs the approval dock sets `dialogs`; one that needs the
 * composer sends a `transcript`; the empty shell is `live: []`.
 */

/** The wire version these fixtures speak. A mismatch makes the UI render its skew message instead. */
export const PROTOCOL = 23;

/** The home directory the fixtures pretend the orchestrator runs under, so paths abbreviate. */
const HOME = "/Users/you";

/** One session, varying only in what a state needs to change. */
function session(overrides = {}) {
  return {
    id: "s1",
    name: "review-ui",
    cwd: "/Users/you/project",
    state: "idle",
    mode: "sandboxed",
    isolation: "sandbox-exec",
    command: "safehouse -- pi --mode rpc",
    scratch: false,
    messageCount: 0,
    pending: 0,
    contextPercent: 12,
    contextTokens: 24000,
    contextWindow: 200000,
    tokensTotal: 4820,
    cost: 0.02,
    dialogs: [],
    warnings: [],
    startedAt: 1766228400000,
    model: "claude-sonnet-4-5",
    modelName: "Sonnet 4.5",
    provider: "anthropic",
    thinkingLevel: "medium",
    ...overrides,
  };
}

/** A `snapshot`, which is what makes the shell render at all. */
function snapshot(live, install) {
  return { kind: "snapshot", live, history: [], historyTotal: 0, home: HOME, ...(install === undefined ? {} : { install }) };
}

const SETUP_INSTALL = {
  version: "0.22.0",
  sessionsRoot: "/Users/you/.pi/agent/sessions",
  workspaceRoot: "/Users/you/.local/share/pi-central/workspaces",
  agentRoot: "/Users/you/.pi/agent",
  agentRootManaged: true,
  protocol: PROTOCOL,
  boxProfile: {
    name: "pi-central",
    path: "/Users/you/.strands/box/profiles/pi-central/profile.toml",
    state: "missing",
    canReveal: false,
  },
};

/** The shared notice events for the base and overlay review states. */
function noticeEvents(snap = snapshot([session({ messageCount: 1 })])) {
  return [
    snap,
    { kind: "transcript", sessionId: "s1", messages: [] },
    {
      kind: "notice",
      code: "image-refused",
      severity: "error",
      message: "image refused: the prompt is 9.2 MB, over the 8 MB limit",
      operation: "prompt",
      sessionId: "s1",
      retryable: true,
    },
    {
      kind: "notice",
      code: "image-refused",
      severity: "error",
      message: "image refused: the prompt is 9.2 MB, over the 8 MB limit",
      operation: "prompt",
      sessionId: "s1",
      retryable: true,
    },
    {
      kind: "notice",
      code: "internal-error",
      severity: "error",
      message:
        "pi exited (code=71): sandbox-exec refused the profile\n[LiteLLM] skipped a model\n[nvim-tmux] not in tmux",
      sessionId: "s1",
    },
  ];
}

/** Answers for the two pickers the canopy opens. */
const MODEL_ANSWERS = {
  listModels: {
    kind: "models",
    sessionId: "s1",
    models: [
      { provider: "anthropic", id: "claude-sonnet-4-5", name: "Sonnet 4.5", reasoning: true, input: ["text", "image"] },
      { provider: "anthropic", id: "claude-haiku-4-5", name: "Haiku 4.5", reasoning: true, input: ["text", "image"] },
    ],
  },
  listThinkingLevels: { kind: "thinkingLevels", sessionId: "s1", levels: ["low", "medium", "high"] },
  contextComposition: {
    kind: "contextComposition",
    sessionId: "s1",
    composition: {
      systemPrompt: 6000,
      tools: 5000,
      conversation: 13000,
      total: 24000,
      estimated: true,
    },
  },
};

/**
 * The states. `events` is what to send after `hello`; `answers` are replies to the page's own requests.
 *
 * `answers` is separate on purpose: those requests arrive while the page renders, so a fixture has to
 * answer them whenever they come rather than in a fixed position in the list.
 */
export const STATES = {
  /** First run: nothing live, nothing historical. */
  empty: () => ({
    events: [snapshot([])],
    answers: {},
  }),

  /** The automatic first scratch session, before its first prompt: the centred composer and its choices. */
  welcome: () => ({
    events: [
      snapshot([
        session({
          name: "Scratch session",
          cwd: "/Users/you/.local/share/pi-central/workspaces/s1",
          scratch: true,
          messageCount: 0,
          contextPercent: null,
          tokensTotal: null,
          cost: null,
        }),
      ]),
      { kind: "transcript", sessionId: "s1", messages: [] },
    ],
    answers: {
      listThinkingLevels: { kind: "thinkingLevels", sessionId: "s1", levels: ["low", "medium", "high"] },
    },
  }),

  /** The same first scratch session while Pi is still starting: the large loader replaces the disabled field. */
  starting: () => ({
    events: [
      snapshot([
        session({
          name: "Scratch session",
          cwd: "/Users/you/.local/share/pi-central/workspaces/s1",
          state: "starting",
          scratch: true,
          messageCount: 0,
          contextPercent: null,
          tokensTotal: null,
          cost: null,
        }),
      ]),
      { kind: "transcript", sessionId: "s1", messages: [] },
    ],
    answers: {},
  }),

  /** One idle session with a conversation, so the rail, header, transcript and composer all render. */
  conversation: () => ({
    events: [
      snapshot([session({ messageCount: 2 })]),
      {
        kind: "transcript",
        sessionId: "s1",
        messages: [
          { role: "user", content: [{ type: "text", text: "Refine the rail spacing." }] },
          {
            role: "assistant",
            content: [
              {
                type: "text",
                text: [
                  "Three changes, in order of how much they move the eye.",
                  "",
                  "- The rail's selected row gains an edge marker.",
                  "- The header's model summary stops truncating.",
                  "- The composer shares the reading column.",
                  "",
                  "```sh",
                  "wc -l packages/ui/src/styles.css",
                  "```",
                ].join("\n"),
              },
            ],
          },
        ],
      },
    ],
    answers: MODEL_ANSWERS,
  }),

  /** A run in flight: the reader's prompt, a running tool, and the live turn card. */
  streaming: () => ({
    events: [
      snapshot([session({ state: "streaming", messageCount: 1 })]),
      { kind: "transcript", sessionId: "s1", messages: [] },
      { kind: "record", sessionId: "s1", record: { type: "agent_start" } },
      { kind: "record", sessionId: "s1", record: { type: "turn_start" } },
      {
        kind: "record",
        sessionId: "s1",
        record: { type: "message_end", message: { role: "user", content: [{ type: "text", text: "Check the rail spacing." }] } },
      },
      {
        kind: "record",
        sessionId: "s1",
        record: { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "wc -l styles.css" } },
      },
    ],
    answers: MODEL_ANSWERS,
  }),

  /** A session blocked on a dialog: the approval dock, and the rail's "needs you" group. */
  approval: () => ({
    events: [
      snapshot([
        session({
          state: "awaiting-approval",
          pending: 1,
          dialogs: [
            {
              id: "d1",
              method: "confirm",
              title: "Run the tests?",
              message: "The agent asks before running npm test.",
              receivedAt: 1766228400000,
            },
          ],
        }),
      ]),
      { kind: "transcript", sessionId: "s1", messages: [] },
    ],
    answers: {},
  }),

  /** A failed spawn: the retry control, the error text, and the rail's failed row. */
  failed: () => ({
    events: [
      snapshot([
        session({
          state: "failed",
          error: "pi exited (code=71): sandbox-exec refused the profile",
          previousError: "spawn failed: ENOENT pi",
        }),
      ]),
    ],
    answers: {},
  }),

  /**
   * A crowded roster for reviewing navigation: project sessions, scratch sessions in different states, and seeded
   * open tabs. The overview can be opened from the rail in a browser script; the fixture itself only seeds what the
   * wire can carry.
   */
  navigation: () => {
    const live = [
      session({ id: "s1", name: "UI refinements", cwd: "/Users/you/git/pi-central/pi-central-ui-on-steroids", state: "idle", sessionFile: "/sessions/ui.jsonl", messageCount: 4 }),
      session({ id: "s2", name: "Docs work", cwd: "/Users/you/git/pi-central/docs", state: "streaming", sessionFile: "/sessions/docs.jsonl", messageCount: 2 }),
      session({ id: "s3", name: "s3", scratch: true, cwd: "/Users/you/.local/share/pi-central/workspaces/s3-a1b2c3d4", state: "idle", sessionFile: "/sessions/scratch-3.jsonl", contextPercent: 4 }),
      session({ id: "s4", name: "s4", scratch: true, cwd: "/Users/you/.local/share/pi-central/workspaces/s4-d4e5f6a7", state: "stopped", sessionFile: "/sessions/scratch-4.jsonl", contextPercent: 2 }),
      session({ id: "s5", name: "s5", scratch: true, cwd: "/Users/you/.local/share/pi-central/workspaces/s5-b7c8d9e0", state: "awaiting-approval", sessionFile: "/sessions/scratch-5.jsonl", dialogs: [{ id: "d1", method: "confirm", title: "Run scratch command?", message: "The agent asks before running a command.", receivedAt: 1766228400000 }] }),
      session({ id: "s6", name: "s6", scratch: true, cwd: "/Users/you/.local/share/pi-central/workspaces/s6-f1a2b3c4", state: "idle", sessionFile: "/sessions/scratch-6.jsonl", contextPercent: 3 }),
    ];
    const history = live.map((item, index) => ({
      path: item.sessionFile,
      id: `id-${item.id}`,
      cwd: item.cwd,
      created: "",
      modifiedMs: 1766228400000 - index * 60_000,
      bytes: 2048,
      messageCount: item.messageCount,
      firstMessage: item.scratch ? `throwaway question ${item.id}` : "",
      cwdExists: true,
      scratch: item.scratch,
    }));
    return {
      events: [
        { ...snapshot(live), history, historyTotal: history.length },
        {
          kind: "transcript",
          sessionId: "s1",
          messages: [
            { role: "user", content: [{ type: "text", text: "Give me a quick way to switch sessions." }] },
            { role: "assistant", content: [{ type: "text", text: "Open sessions now sit in the topbar, while the rail keeps the triage list and the overview handles cleanup." }] },
          ],
        },
      ],
      answers: {
        ...MODEL_ANSWERS,
        prefs: {
          "pi-central.tabs": JSON.stringify({
            paths: ["/sessions/ui.jsonl", "/sessions/docs.jsonl", "/sessions/scratch-3.jsonl"],
            activePath: "/sessions/ui.jsonl",
          }),
        },
      },
    };
  },

  /**
   * The notice stack: one refusal repeated, one multi-line failure, and a second plain error.
   *
   * The repetition is the point of the count, and the multi-line message is the point of the
   * withheld-detail line — neither is visible from a single single-line notice.
   */
  notices: () => ({ events: noticeEvents(), answers: {} }),
  /** Notices with the overview sheet open: the policy suppresses the stack. */
  "notices-overview": () => ({ events: noticeEvents(), answers: {} }),
  /** Notices with the rail drawer open below the breakpoint: the stack is hidden. */
  "notices-drawer": () => ({ events: noticeEvents(), answers: {} }),
  /** Notices with the rail pinned preview open above the breakpoint: the stack is hidden. */
  "notices-rail-preview": () => ({
    events: noticeEvents(),
    answers: { prefs: { "pi-central.rail": JSON.stringify({ hidden: true }) } },
  }),
  /** Notices with a true modal open: the stack is hidden. */
  "notices-settings": () => ({ events: noticeEvents(), answers: {} }),
  /** Notices with the side panel open: the stack remains visible and clears it. */
  "notices-panel": () => ({ events: noticeEvents(), answers: {} }),
  /** Notices on a setup page: the stack remains visible, with no shell shortcuts. */
  "notices-setup": () => ({
    events: noticeEvents(snapshot([session({ messageCount: 1 })], SETUP_INSTALL)),
    answers: {},
  }),

  /**
   * One completion event with granted browser permission. The review script installs a fake Notification
   * constructor before load and asserts the constructor is called and no toast is rendered (SN-4).
   */
  completion: () => ({
    events: [
      snapshot([session({ messageCount: 1 })]),
      { kind: "transcript", sessionId: "s1", messages: [] },
      {
        kind: "completion",
        completion: {
          completionId: "c-review-1",
          sessionId: "s1",
          sessionName: "review-ui",
          cwd: "/Users/you/project",
          outcome: "completed",
          excerpt: "Finished the review.",
          finishedAt: 1766228400000,
        },
      },
    ],
    answers: {
      prefs: { "pi-central.completion-notifications-background-only": "off" },
    },
  }),

  /**
   * A long model name, a long session name and a deep path: the case where the header truncates.
   *
   * Those three are the ones a review keeps finding clipped, and none of them is reachable by reading
   * the stylesheet — the truncation depends on measured text width.
   */
  longnames: () => ({
    events: [
      snapshot([
        session({
          name: "pi-central-ui-refinements-worktree-session",
          cwd: "/Users/you/git/pi-central/pi-central-ui-refinements",
          model: "claude-sonnet-4-5-with-a-deliberately-long-name-versus-the-short-one",
          modelName: "claude-sonnet-4-5-with-a-deliberately-long-name-versus-the-short-one",
        }),
      ]),
      { kind: "transcript", sessionId: "s1", messages: [] },
    ],
    answers: {},
  }),
};

/**
 * The messages to send after `hello`, and the answers to the page's own requests.
 *
 * Throws on an unknown state rather than sending an empty fixture: a review of the boot screen, mistaken
 * for a review of the shell, is the failure mode a typo would otherwise produce.
 */
export function scenario(name) {
  const make = STATES[name];
  if (make === undefined) {
    throw new Error(`unknown UI fixture state: ${JSON.stringify(name)}. Known: ${Object.keys(STATES).join(", ")}`);
  }
  return make();
}
