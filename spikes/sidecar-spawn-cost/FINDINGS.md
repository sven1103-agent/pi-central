# What a session browser costs to bring up

**Status:** measured on macOS, from an agent sandbox — which is why one column is BLOCKED rather than missing.
**Issue:** [#316](https://github.com/sven1103-agent/pi-central/issues/316)
**Harness:** [measure.ts](measure.ts) (sidecar), [measure-pi.ts](measure-pi.ts) (pi, for scale)

Versions are deliberately not recorded here — `npm run check:version` refuses a Markdown file that states the
current one. Run `node --version`, `pi-central --version`, `safehouse --version` for the day of a run.

## The question

#316 says a restored session comes back without its browser, because the restore runs before any UI is connected
and the reader's switch lives in the UI. A proposal followed: make a companion cheap to spawn, then attach one
after the restore. That is only worth designing around if "cheap" is true, so these are the numbers.

## The numbers

| Phase | What it is | min / p50 / max |
| --- | --- | --- |
| **compose** | Policy rendered, profile + fragment directories made, files written. No process. | **0.1 / 0.2 / 0.9 ms** |
| **spawn → listening**, alone | node starts, imports the sidecar module graph through the type stripper, parses argv, binds, announces. | **89 / 91 / 93 ms** |
| **spawn → listening**, 8 at once | 3 rounds, all 24 came up. Per sidecar, then whole fleet. | **149 / 173 / 189 ms** each; fleet **~190 ms** |
| **answering `info`** | The MCP route works end to end (initialize + tools/call), no browser involved. | **+9 to +20 ms over listening** |
| **`sessionAt`** | One session header read, the restore's other per-session work. | **0.1 / 0.2 / 0.9 ms** |
| **`pi --mode rpc` answered** | The floor on one Pi process, measured with `--no-session`. | **767 / 789 / 2884 ms** |
| **first capture** | A real screenshot, including launching Chrome. | **BLOCKED — see below** |

Supporting floors, for scale: bare `node -e ""` is ~50 ms; `node -e import(...sidecar.ts)` with no serve is
~90 ms; `safehouse --help` is ~30 ms; `pi --version` is ~160 ms.

## What the numbers say

**Compose is free.** Two hundred calls at 0.2 ms p50 means the policy render, the two `mkdirSync`s and the file
writes are not a cost anyone can feel. There is nothing to optimise here, and the ordering constraint that makes
the sidecar expensive to *reason about* (token → env → `--env-pass`, then `mcp.json` written only after the
bind) costs no measurable time.

**Forking a sidecar is not the cost; starting Node is.** One sidecar is ~90 ms and eight are ~175 ms each, so the
marginal cost of the seventh and eighth is about 85 ms of CPU contention, not 8× serialisation. The ~50 ms floor
is node itself, and the remaining ~40 ms is the sidecar's own TypeScript being stripped and imported.

**A restore is not waiting on sidecars, and never was.** `readyMcpConfigArgs` already awaits `handle.ready`
before building Pi's argv, so the sidecar's 150 ms overlaps nothing important: measured on the same machine, one
`pi` process takes **~790 ms** to answer its first `get_state`. Eight sidecars (190 ms, all in parallel) finish
long before eight Pi processes do. So a sidecar is not what makes a restore slow — and optimising it will not make
one fast.

**What that does to the "cheap sidecar" proposal:** it is already cheap, so cheapness was never the blocker. The
blocker is that Pi reads `--mcp-config` once, at launch. A sidecar spawned after the restore is invisible to a
`pi` that started without the flag, at any price. Making the spawn cheaper and making the attach possible are
different problems, and only the second one is #316.

## What could not be measured, and why

The one number that includes launching Chrome is blocked twice over, and both refusals are the constraints rather
than accidents:

1. **The sanctioned path needs a sandbox this process cannot nest** (C1). `spawnSidecar` runs
   `safehouse --workdir … --append-profile … -- node sidecar.ts`, and from inside an agent sandbox
   `sandbox-exec` answers `sandbox_apply: Operation not permitted`. The sidecar exits 71 before it listens, and
   the failure message is exactly the one production would show. Measured, quoted, not worked around.
2. **Chrome cannot start here at all.** Spawning it directly fails before any of our code runs:
   `dyld: Library not loaded: …/libaperitif.dylib — Reason: tried … (blocked by sandbox)`. So the CDP pipe never
   reaches `Target.getTargets`, and a capture through the unwrapped sidecar times out at the driver's own 20 s
   bound. That timeout is a fact about this sandbox, **not** a cost of a screenshot.

To fill it in, one run from a **plain** terminal:

```bash
node spikes/sidecar-spawn-cost/measure.ts       # sidecar phases
node spikes/sidecar-spawn-cost/measure-pi.ts    # pi, for scale
```

Until then the honest statement is: a sidecar is ~90 ms alone and ~175 ms in a fleet of eight, a Pi session is
~790 ms, and the browser's own cost is unknown here but is the number a reader actually waits for on first
capture — and it is lazy (`sidecar.ts` launches the browser on the first verb that needs one, not at listen).

## The one thing this measurement does settle

If the proposal is "spawn sidecars when the UI's answer arrives", the per-session cost of that is **~175 ms in a
fleet of eight**, about a fifth of the time a restore already spends per session on `pi`. It is affordable. But
it buys a browser the *orchestrator* can drive (`probe`, `capture`, the rail badge) and not one the restored
session can reach, because `/mcp` is not in that `pi`'s argv. Closing that gap needs either a static `mcp.json`
the orchestrator proxies — so the file can be written at spawn time and the target chosen later — or a `reload`
after the attach.
