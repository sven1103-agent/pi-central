# ADR-0029 — Pi Central ships no custom Pi extensions

- **Status:** Accepted
- **Date:** 2026-12-22
- **Supersedes:** [ADR-0015](0015-reload-through-an-extension.md)

## Context

[ADR-0015](0015-reload-through-an-extension.md) gave Pi Central a **Reload resources** control by provisioning a
custom Pi extension into the agent directory (`<agentDir>/pi-central/extensions/reload.js`) and loading it with
`--extension`. Pi's RPC surface has no `reload` command, and `/reload` is a built-in TUI command that does not run
through `prompt`; an extension-registered command was the only route to `ctx.reload()`.

That mechanism is not portable to every user. Box sessions own their agent directory and grants, so Pi Central
deliberately does not provision the extension into the host Pi directory for them and the reload control fails or is
withheld. An agent tree Pi Central does not own cannot be written to either. Worse, the UI advertised **Reload
resources** as if it were a Pi capability, so a reader whose session lacked the extension got a control that was a
lie. Shipping a product feature that depends on a custom Pi extension also breaks Pi Central's promise to work with
the Pi a user already has, not a patched one.

## Decision

1. **Pi Central ships no custom Pi extension.** The `reload-extension.ts` module and its provisioning are deleted;
   no session is launched with `--extension`, and `policy.ts` has no extension field or argument helper.
2. **The Reload resources feature is removed end to end.** The `reload` control and `LiveSession.reloading` field
   leave the protocol (version 19); the orchestrator's `Supervisor#reload`, transport routing and capability entry
   are removed; and the UI removes reload from the control-wheel menu, composer chrome, Session panel and the
   reload confirmation dialog.
3. **The toolset staleness check stays.** It is a plain filesystem read of watched resource locations and needs no
   extension. Its changed message now advises starting a new session to pick up new resources instead of promising
   a reload. The `toolset` / `toolsetError` controls and events remain at protocol v12 compatibility
   (`supportsToolset`).
4. **The policy is guarded.** Orchestrator policy/invariant tests assert no custom extension file exists, no
   `--extension` argument is composed, and the old extension-backed reload path cannot return. The protocol
   wire-surface test records version 19 without a `reload` control. A history of the removed design remains in
   ADR-0015's superseded record.

## Consequences

**Positive**

- Every Pi session works with the Pi install the user already has; features no longer silently depend on Pi Central
  writing an executable extension into an agent directory.
- Box and external-agent sessions lose a control that could not work for them instead of showing a lie.
- The protocol no longer carries a control that only one side can satisfy; `PROTOCOL_VERSION` v19 makes an old/new
  mismatch fail at the handshake rather than as a broken button.

**Negative**

- A running session cannot pick up a new skill, extension, prompt template or MCP server without a restart or a new
  session. The toolset readout says when changes exist, but there is no in-place reload.
- The removed reload feature leaves protocol v12–v18 orchestrators still accepting a `reload` control that the v19 UI
  no longer sends; an old UI talking to a v19 orchestrator is refused by the version check.

## Alternatives considered

- **Keep reload but disable it in Box sessions.** Rejected: the capability still depends on a custom Pi extension,
  which is not portable to every installation, and the user-facing promise remains fragile.
- **Only hide the Reload button in the UI.** Rejected: the orchestrator would keep provisioning and executing an
  extension, so the policy violation and the dead wire control would remain.
- **Remove the toolset check along with reload.** Not needed: the check does not use an extension, and its staleness
  fact is still useful when the remedy is starting a new session.
- **Send `/reload` through `prompt`.** Rejected by measurement and Pi's docs: `/reload` is a built-in TUI command and
  would be delivered to the model as a user message.

## Verification

- `orchestrator/test/invariants.test.ts` asserts no reload extension module, no `--extension` in policy, and no
  extension-backed reload path; `policy.test.ts` asserts neither sandboxed nor direct mode adds `--extension`.
- `protocol/test/wire-surface.test.ts` pins the v19 surface (no `reload` control, toolset pair retained) and
  `supportsToolset`.
- UI tests cover the control-wheel menu without Reload, the toolset report, and the composer's Compact-only chrome;
  the reload dialog and `reload` references are gone from `App`.
