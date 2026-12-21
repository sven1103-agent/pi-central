/**
 * The marks in the two activity bars.
 *
 * ## Why drawn shapes and not text codepoints
 *
 * The bars used to name their items with one Unicode character each — `◪` Sessions, `◉` Session, `▤` Files, `≡` Trace,
 * `↺` History, `☰` the roster, `⚙` Settings, `?` the keys, `◫`/`◨` the panel — set at 16px. Reported from use: the
 * icons are *"way too small to recognise"*, and measuring them showed why size was only half of it. At 16px the ink
 * was nine to fifteen pixels wide inside a 40px target, and the marks themselves are geometric fills: a quadrant, a
 * filled circle, a striped square. Nothing in that set is a picture of the thing it names, so enlarging the same
 * codepoints would have produced larger abstract shapes rather than recognisable ones.
 *
 * Two decisions follow, and they are separate:
 *
 *   - **24px** instead of 16px, in a bar that keeps its 48px width. The item target stays 40px — 8px of breathing room
 *     either side — so nothing about the bar's geometry or its 96px cost changes.
 *   - **a recognisable silhouette** per item: a clock for History, a sidebar for the roster, a target for the session,
 *     a speech bubble for the conversation. `SessionControlBar` already argues this for its own controls, and for the
 *     same measured reason: `⌫` (U+232B) rendered as an empty box on macOS because the platform fallback has no
 *     Technical block. An inline path has no font to miss it.
 *
 * ## Why the icons are not smaller in focus mode
 *
 * Focus mode narrows the bars (48px → 36px) and it used to shrink the marks with them, to 14px in a 30px item. That
 * made the mode's own exit *less* recognisable exactly while the rest of the chrome was leaving: the argument for
 * shrinking assumed reading focus is a mode for people who already know where everything is, which is the opposite of
 * what a mode that removes eight other surfaces can promise.
 *
 * So the item and its mark keep their size and only the BAR narrows. That is the same shape as the rule `focus-mode`
 * already asserts — *"narrowed, not removed"*, because the bars are the way back.
 *
 * ## Stroke weight, and why 1.5
 *
 * `SessionControlBar`'s 16px marks are stroked at 1.5 in a 16-unit box, which is 1.5 real pixels at 16px and 2.25 at
 * 24px if scaled. These are drawn in the same 16-unit box at `strokeWidth: 1.3`, so a 24px render strokes at 1.95px —
 * the weight of a 16px icon drawn slightly heavier, not the weight of an "afterthought".
 */

/** The names a bar item may carry. One name, one picture, asserted in `components.test.mjs`. */
export type NavIconName =
  | "sessions"
  | "history"
  | "roster"
  | "keys"
  | "settings"
  | "panel-shown"
  | "panel-hidden"
  | "mode-session"
  | "mode-files"
  | "mode-trace";

const common = {
  className: "navrail-icon",
  viewBox: "0 0 16 16",
  width: 24,
  height: 24,
  // Decoration: the button carries the label, so an announced path would put "graphic" before every destination.
  "aria-hidden": true,
  focusable: "false" as const,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.3,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/**
 * The gear: a body ring, eight teeth around it, and a hole.
 *
 * `SessionPeek` records the rule this follows: do not depend on a codepoint in a block the platform may not carry.
 *
 * The teeth are generated rather than hand-written so the shape is symmetric — eight radial lines at 45° apart, from
 * the body's edge (r = 5.5) outward (r = 7.35). Two earlier attempts are worth recording, because each looked plausible
 * in a path string and wrong on screen: teeth with no body read as a sun with a hole in it, and a polygon outline with
 * trapezoid teeth reads as a cog with an unreadable middle at 24px.
 */
const GEAR_TEETH =
  "M8 2.5L8 0.65M11.89 4.11L13.2 2.8M13.5 8L15.35 8M11.89 11.89L13.2 13.2M8 13.5L8 15.35M4.11 11.89L2.8 13.2M2.5 8L0.65 8M4.11 4.11L2.8 2.8";

export function NavIcon({ name }: { name: NavIconName }) {
  switch (name) {
    case "sessions":
      /*
       * A speech bubble: the app's list of conversations.
       *
       * It was `◪`, a filled quadrant — the "page with something said in it" reading was in the comment, not in the
       * picture, which is the defect this file exists to fix. The bubble plus its tail is the one shape that means
       * "conversation" without a legend.
       */
      return (
        <svg {...common}>
          <path d="M2.5 4.25A1.75 1.75 0 0 1 4.25 2.5h7.5a1.75 1.75 0 0 1 1.75 1.75v5a1.75 1.75 0 0 1-1.75 1.75H7.5L4.25 13.5v-2.5h0a1.75 1.75 0 0 1-1.75-1.75z" />
          <path d="M5 5.25h6M5 7.75h3.5" />
        </svg>
      );
    case "history":
      /*
       * A clock with a counter-clockwise arrow: "sessions that happened".
       *
       * The arrow is what separates it from a plain clock (a timer, a wait) and says which direction the past is. The
       * old mark was the bare `↺` arrow, which said "undo" or "refresh" to everyone who did not already know.
       */
      return (
        <svg {...common}>
          <path d="M2.6 8a5.4 5.4 0 1 0 1.58-3.82" />
          <path d="M2.5 2.6v3h3" />
          <path d="M8 5.25V8l2 1.4" />
        </svg>
      );
    case "roster":
      /*
       * A sidebar: a frame with its left column divided off.
       *
       * The control shows and hides the session list, so the picture is the layout it acts on. It was `☰` — three
       * lines, which every app uses for "menu" — and a menu is not what the button does.
       */
      return (
        <svg {...common}>
          <rect x="2.25" y="3.25" width="11.5" height="9.5" rx="1.5" />
          <path d="M6.25 3.25v9.5" />
        </svg>
      );
    case "keys":
      /*
       * A keyboard: a rounded case, a space bar, and rows of keys.
       *
       * It was `?` typed as text, then a keycap with a question mark drawn inside it, which at 24px read as a speech
       * bubble with punctuation in it. The keyboard is what the sheet actually lists, and it is the one shape in this set
       * whose meaning survives being small.
       */
      return (
        <svg {...common}>
          <rect x="1.25" y="4.25" width="13.5" height="7.5" rx="1.5" />
          <path d="M3.5 6.5h.01M5.9 6.5h.01M8.3 6.5h.01M10.7 6.5h.01M13.1 6.5h.01" strokeWidth={1.6} />
          <path d="M3.5 9.5h.01M5.9 9.5h.01M10.7 9.5h.01M13.1 9.5h.01" strokeWidth={1.6} />
          <path d="M6.6 9.5h3.2" />
        </svg>
      );
    case "settings":
      // The gear: a body ring, a hole, and eight teeth on the outside. See `GEAR_TEETH`.
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.5" />
          <circle cx="8" cy="8" r="2.15" />
          <path d={GEAR_TEETH} />
        </svg>
      );
    case "panel-shown":
      /*
       * A frame divided by a vertical rule: two panes, so the panel is showing.
       *
       * Kept from the pair the reader asked for (`◫`/`◨`) as a DEPICTION rather than a direction: the right-hand half is
       * the panel's side, and the mark says whether that side is there. What changed is the drawing — a real frame with
       * corner radii instead of a codepoint that renders as a plain square in most fallbacks.
       */
      return (
        <svg {...common}>
          <rect x="2.25" y="3.25" width="11.5" height="9.5" rx="1.5" />
          <path d="M9.75 3.25v9.5" />
        </svg>
      );
    case "panel-hidden":
      /*
       * The same frame with its RIGHT half filled: one pane, the panel is gone.
       *
       * The filled half is the panel's side, so the picture says which side is missing — which is why it is a fill and
       * not an arrow. `fill="currentColor"` only inside this path, so the frame's outline stays a stroke.
       */
      return (
        <svg {...common}>
          <rect x="2.25" y="3.25" width="11.5" height="9.5" rx="1.5" />
          <path d="M9.75 3.25h2.5a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5h-2.5z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "mode-session":
      /*
       * The session's own facts: an `i` in a circle.
       *
       * It was `◉`, then a target — a ring with a centre dot. Enlarged, a target still says "record" or "locate" before
       * it says "details about this session", and it was the one mark a review could not name. The information mark is
       * what every icon system uses for "facts about the thing you are looking at", which is what this mode is.
       */
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.75" />
          <path d="M8 7.4v3.4" />
          <path d="M8 5.1h.01" strokeWidth={1.7} />
        </svg>
      );
    case "mode-files":
      // A folder: the session's working directory. It was `▤`, a square striped with rules.
      return (
        <svg {...common}>
          <path d="M1.75 4.4A1.15 1.15 0 0 1 2.9 3.25h2.85c.31 0 .6.12.82.34l.78.75h5.75a1.15 1.15 0 0 1 1.15 1.15v5.76a1.15 1.15 0 0 1-1.15 1.15H2.9a1.15 1.15 0 0 1-1.15-1.15z" />
        </svg>
      );
    case "mode-trace":
      /*
       * A ledger: three lines, the last one shorter, each with a leading rule.
       *
       * It was `≡` — three equal lines, which is the "hamburger menu" shape in every app, in a bar where a menu is the
       * one thing the control is not. An uneven list with a hanging rule reads as a log of entries.
       */
      return (
        <svg {...common}>
          <path d="M2.6 4.4h1.1M5.75 4.4h7.65" />
          <path d="M2.6 8h1.1M5.75 8h7.65" />
          <path d="M2.6 11.6h1.1M5.75 11.6h4.6" />
        </svg>
      );
    default:
      // Unreachable in the type system; drawn as the generic dot rather than throwing inside a bar item.
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5" />
        </svg>
      );
  }
}
