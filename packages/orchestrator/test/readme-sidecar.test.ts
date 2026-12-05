import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { VERB_NAMES } from "../src/sidecar-control.ts";

/**
 * The README's session-browser section, held to the code it describes.
 *
 * `/README.md` is the page that decides whether anyone reads the rest, and the section was written as prose
 * that described the feature accurately and interested nobody. It now opens with what the reader gets, shows
 * a diagram, lists the five verbs and states why Playwright's MCP server was not reused.
 *
 * The risk that creates is the ordinary one for prose: a `VERB_NAMES` rename or a sixth verb would leave the
 * README claiming a surface that no longer exists, and nothing would notice. So the claim is asserted against
 * the constant that dispatches the verbs, not against a copy of it.
 *
 * ## What the README hands off, and what that changed here
 *
 * The README is a front door: it introduces the product and hands the rest to the manual at
 * <https://sven1103-agent.github.io/pi-central/>. The full Playwright argument and its
 * measured-versus-inferred grading now live only in `docs/UI-SIDECAR-DESIGN-OPTIONS.md`, so two assertions
 * that used to check the README for that content check the document that owns it instead, and check the
 * README for a link that reaches it.
 *
 * Falsification, each named because each was run: delete the `act` row from the tool table and the first test
 * fails with `act` named. Delete `assets/ui-sidecar.svg` and the second fails. Point the Playwright paragraph
 * at the document without the `#what-is-measured-and-what-is-inferred` anchor and two tests fail — the link
 * assertion and the grading assertion, which would otherwise have been satisfied by the file merely being
 * linked. Flip one `**inferred**` row in the engineering record to `**measured**` and the last test fails on
 * the count, which is the drift it exists to catch.
 */

const ROOT = join(import.meta.dirname, "..", "..", "..");
const readme = readFileSync(join(ROOT, "README.md"), "utf8");

test("every verb the sidecar dispatches has a row in the README's tool table", () => {
  // Scoped to the TABLE, not to the file. The first version of this test asked whether the README mentioned
  // `act` anywhere, and passed with the act row deleted, because the prose below the table names it too — a
  // guard that could not fail for the reason it claimed. The table is what a reader scans for the surface.
  const table = readme.slice(
    readme.indexOf("| Tool | What it answers |"),
    readme.indexOf("```", readme.indexOf("| Tool | What it answers |") + 1),
  );
  assert.ok(table.includes(VERB_NAMES[0]), "precondition: the tool table was found");
  for (const verb of VERB_NAMES) {
    assert.ok(
      table.includes("| **`" + verb + "`** |"),
      "the tool table must have a row for `" + verb + "`, not merely mention it in prose",
    );
  }
});

test("the README's session-browser diagram exists and is a themed, described SVG", () => {
  // The diagram is load-bearing, not decoration: it is the only place the sibling-sandbox shape and the one
  // wire between the two frames are shown rather than described. An <img> pointing at a missing file renders
  // as a broken icon, and an SVG without a <desc> is invisible to a reader who cannot see it.
  const reference = /!\[[\s\S]*?\]\((assets\/ui-sidecar\.svg)\)/.exec(readme);
  assert.ok(reference !== null, "the session-browser section must embed assets/ui-sidecar.svg");
  const path = join(ROOT, "assets", "ui-sidecar.svg");
  assert.ok(existsSync(path), "the embedded diagram must exist");
  const svg = readFileSync(path, "utf8");
  assert.match(svg, /role="img"/, "the diagram must declare itself an image");
  assert.match(svg, /<desc id=/, "and carry a description, which is its alt text for a screen reader");
  assert.match(svg, /prefers-color-scheme/, "and follow the reader's theme, like the architecture diagram");
});

test("the README states why Playwright's MCP server was not reused", () => {
  // The question arrives in the same form every time. The section answers it with the measurement that
  // decided it, so a reader does not have to open an ADR to find out that the answer is not "we did not
  // know about it".
  const section = readme.slice(
    readme.indexOf("Why not just run Playwright's MCP server?"),
    readme.indexOf("### What it is not"),
  );
  assert.ok(section.length > 200, "the section must exist and have substance");
  for (const evidence of ["browser_evaluate", "tools/call", "no auth header"]) {
    assert.ok(
      section.toLowerCase().includes(evidence.toLowerCase()),
      "the answer must cite " + JSON.stringify(evidence) + ", which is what makes it a measurement",
    );
  }
});

test("the Playwright rejection is presented as a comparison of authority, not of capability", () => {
  // The question arrives as "is our server better?" and the honest answer is that it is not more careful — it
  // is narrower BY CONSTRUCTION. If that framing is lost, the section reads as a preference between two
  // browsers.
  const section = readme.slice(
    readme.indexOf("Why not just run Playwright's MCP server?"),
    readme.indexOf("### What it is not"),
  );
  assert.match(section, /where the decision is\s+made|where the decision is made/i, "it must name WHERE the limit lives");
  assert.ok(
    /the browser\*\* — 25 tools|\*\*the browser\*\*/.test(section),
    "and that Playwright offers the browser rather than a verb set",
  );
  /*
   * The three scenarios — confused deputy, neighbouring session, injected instruction — used to be graded
   * here in full, and the README now NAMES them and links to their grading, because the README is a front
   * door and the grading is the engineering record's job (`docs/UI-SIDECAR-DESIGN-OPTIONS.md` §2).
   *
   * So the assertion is that they are still named and that the link still resolves — not that their content
   * is reproduced. Pinning the content here would guard a copy of a document that moved, and the copy is
   * exactly what would drift.
   */
  for (const scenario of ["confused deputy", "neighbouring session", "injected instruction"]) {
    assert.ok(section.toLowerCase().includes(scenario), "the section must keep naming the " + scenario + " scenario");
  }
  assert.ok(
    section.includes("docs/UI-SIDECAR-DESIGN-OPTIONS.md#what-is-measured-and-what-is-inferred"),
    "and must link to the row-by-row grading, which is where the three scenarios are answered",
  );
});

test("the graded claims live in the engineering record, and the README points at them", () => {
  /*
   * The failure this prevents is the seductive one: a threat model written in the past tense, where a
   * reasonable inference reads exactly like a run.
   *
   * Where it is prevented MOVED. The README used to carry the measured-vs-inferred table itself, and it now
   * links to `docs/UI-SIDECAR-DESIGN-OPTIONS.md#what-is-measured-and-what-is-inferred` instead — so the
   * table is asserted in the document that now owns it, and the README is asserted to reach it.
   *
   * Keeping the old assertion here would have quietly tested a table the README no longer has, which is the
   * "a guard that cannot fail for the reason it claims" shape this repository keeps writing tests about.
   */
  const section = readme.slice(
    readme.indexOf("What is measured, and what is inferred"),
    readme.indexOf("### What it is not"),
  );
  assert.ok(section.length > 0 || readme.includes("docs/UI-SIDECAR-DESIGN-OPTIONS.md#what-is-measured"),
    "the README must reach the grading, by section or by link");

  const design = readFileSync(join(ROOT, "docs", "UI-SIDECAR-DESIGN-OPTIONS.md"), "utf8");
  const grading = design.slice(
    design.indexOf("### What is measured, and what is inferred"),
    design.indexOf("## 3."),
  );
  assert.ok(grading.length > 400, "the grading table must exist in the document that owns it");
  assert.ok(grading.includes("**measured**"), "at least one row must claim a measurement");
  assert.ok(grading.includes("**inferred**"), "and the inferences must be labelled as such, not left implicit");
  // Three of the six rows are inferences, and a table that drifted to all-measured would be a false claim.
  const inferred = grading.split("**inferred**").length - 1;
  assert.ok(inferred >= 3, "the three scenarios are inferences and must stay labelled; found " + inferred);
});
