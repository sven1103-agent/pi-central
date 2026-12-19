#!/bin/sh
# probe-playwright.sh - find out why a boxed Playwright browser dies.
#
# The failure is invisible in `box runs history`. An MCP server is a LEAF sandbox: Box records no
# fs:* decision for a leaf's own opens, and none for its children either. So a browser crashes with
# a clean history and a crash window, and the only evidence is the OS report and the server's stderr.
#
# Three answers this separates, and they need different fixes:
#
#   DYLD    the loader cannot read a framework inside the bundle   -> a `read` grant is missing
#   MACH    a Mach service was refused                             -> the `mach` table is short
#   GUI     the window server, a com.apple. service Box refuses    -> a headed browser cannot work
#   START   Chromium's own child-process bootstrap failed          -> not a policy problem
#
#   sh probe-playwright.sh              # inventory, grants, and recent crash reports
#   sh probe-playwright.sh <box-id>     # also dump that run's permits and denials
#   sh probe-playwright.sh --debug      # how to get the browser's own output in a session
#
# It only reads. It never touches a profile, a policy, or the browser cache.
set -eu

MODE=reports
BOX_ID=
for arg in "$@"; do
    case $arg in
        --debug) MODE=debug ;;
        -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        -*) printf 'probe-playwright: unknown flag %s\n' "$arg" >&2; exit 2 ;;
        *) BOX_ID=$arg ;;
    esac
done

say() { printf '\n=== %s ===\n' "$*"; }

# --- 1. what this machine has -------------------------------------------------------------
say "Playwright browser cache"
CACHE="$HOME/Library/Caches/ms-playwright"
if [ -d "$CACHE" ]; then
    for d in "$CACHE"/*/; do
        [ -d "$d" ] || continue
        printf '  %s\n' "$(basename "$d")"
    done
else
    printf '  absent: %s\n  Nothing has downloaded a Playwright browser for this user.\n' "$CACHE"
fi

say "The binaries that matter"
if [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
    printf '  present  %s\n' "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
else
    printf '  absent   %s\n' "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
fi
if [ -d "$CACHE" ]; then
    # Firefox's binary sits under Nightly.app/Contents/MacOS, one level deeper than the others, so a
    # shallow -maxdepth misses it. Each engine is looked for where it actually lives.
    find "$CACHE" -maxdepth 6 -type f \
        \( -name 'chrome-headless-shell' \
           -o -name 'firefox' \
           -o -name 'Google Chrome for Testing' \
           -o -name 'pw_run.sh' \
           -o -name 'Playwright' \) \
        2>/dev/null | while IFS= read -r b; do
        printf '  present  %s\n' "$b"
    done
fi

# --- 2. what the PROFILE granted the server -----------------------------------------------
say "Grants on the resolved profile's server table"
if command -v box >/dev/null 2>&1; then
    # `box profile show` is the oracle rather than the TOML: the profile merges with four packs, and
    # only Box knows the result. `--format json --full` also carries the resolved policy.
    if box profile show pi-box-profile --format json --full >"$TMPDIR/probe-profile.json" 2>"$TMPDIR/probe-profile.err"; then
        python3 - "$TMPDIR/probe-profile.json" <<'PY'
import json, re, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception as exc:
    print("  box printed no readable JSON:", exc)
    print("  run this yourself to see what it said:  box profile show pi-box-profile --format json --full")
    raise SystemExit(0)
pw = d.get("box_toml", {}).get("mcp", {}).get("playwright", {})

def path_of(e):
    return e if isinstance(e, str) else (e or {}).get("path", "")

reads = [path_of(e) for e in pw.get("filesystem", {}).get("read", [])]
print("  server read grants that matter:")
for p in reads:
    if "Chrome" in p or "ms-playwright" in p or "mcp-cache" in p:
        print("    " + p)
if not any("ms-playwright" in p for p in reads):
    print("    !! no ms-playwright grant survived resolution. Box DROPS an absent optional path")
    print("       silently for a server table, so check the directory exists on this user's account.")
print("  mach:", json.dumps(pw.get("mach", {})))

pol = d.get("policy") or ""
if not isinstance(pol, str):
    pol = json.dumps(pol)
print("  browser_spawn permits resolved:", len(re.findall(r'@id\("browser_spawn', pol)))
print("  Box's own mcp_playwright_spawn rule:", "present" if 'mcp_playwright_spawn' in pol else "ABSENT")
PY
    else
        printf '  box profile show failed:\n'
        sed 's/^/    /' "$TMPDIR/probe-profile.err" | head -8
    fi
else
    printf '  box is not on PATH; run this from a shell where `box --version` works.\n'
fi

# --- 3. the run, if one was named ----------------------------------------------------------
if [ -n "$BOX_ID" ] && command -v box >/dev/null 2>&1; then
    say "Permits in run $BOX_ID"
    box runs history "$BOX_ID" --format json 2>/dev/null | python3 -c '
import json, sys
try:
    rows = json.load(sys.stdin)
except Exception as exc:
    print("  cannot read the run:", exc); raise SystemExit(0)
if not isinstance(rows, list):
    rows = rows.get("rows", [])
permits = [r for r in rows if (r.get("result") or "") == "permit"]
denies = [r for r in rows if (r.get("result") or "") == "deny"]
print("  shell:spawn permits (what the box actually started):")
for r in permits:
    if r.get("action") == "shell:spawn":
        print("    %s   rule=%s" % (r.get("resource"), r.get("rule")))
calls = [r for r in permits if r.get("action") == "mcp:call"]
print("  mcp:call permits:", len(calls))
for r in calls:
    print("    " + str(r.get("resource")))
print("  denials:", len(denies))
for r in denies:
    print("    %s %s   rule=%s" % (r.get("action"), r.get("resource"), r.get("rule")))
print()
print("  NOTE: a leaf (MCP server, tool) raises no fs:* rows of its own, and its children raise")
print("  none at all. A browser dying inside that sandbox therefore looks CLEAN here. Absence of")
print("  a denial is not evidence the browser worked.")
'
fi

# --- 4. crash reports ----------------------------------------------------------------------
say "Crash reports"
REPORTS="$HOME/Library/Logs/DiagnosticReports"
if [ ! -d "$REPORTS" ]; then
    printf '  unreadable: %s\n' "$REPORTS"
    printf '  If you are running this from inside a sandbox, that is expected. Run it in a normal\n'
    printf '  Terminal instead: this is the one section that needs the real OS view.\n'
    exit 0
fi

found=0
# NUL-separated and `read -r`, because a report's name holds spaces: "Google Chrome-2026-....ips".
# A `for f in $(ls ...)` split that into three words and every one of them failed to open.
ls -t "$REPORTS" 2>/dev/null \
    | grep -iE 'chrome|chromium|firefox|playwright|webkit' \
    | head -3 >"$TMPDIR/probe-reports.txt" || true
while IFS= read -r f; do
    [ -n "$f" ] || continue
    found=1
    say "Report: $f"
    # A .ips file is a JSON header line followed by the body JSON. Both halves are searched, because
    # which one carries the dyld note differs between macOS versions.
    head -c 400000 "$REPORTS/$f" | python3 -c '
import json, re, sys
raw = sys.stdin.read()

# A .ips file is a JSON header line, then the body JSON. Parse both; fall back to regexes only when the
# file is truncated, which head can do on a big report.
header, body = {}, {}
lines = raw.splitlines()
try:
    header = json.loads(lines[0])
except Exception:
    pass
try:
    body = json.loads("\n".join(lines[1:]))
except Exception:
    m = re.search(r"\{.*\}", raw, re.S)
    if m:
        try: body = json.loads(m.group(0))
        except Exception: body = {}

print("  app:      ", header.get("app_name") or body.get("procName") or "?")
# THE deciding field. `app_name` is a display name: a Playwright Chromium build can report itself as
# "Google Chrome" while running from the ms-playwright cache. procPath is the file that actually ran.
print("  binary:   ", body.get("procPath") or body.get("path") or header.get("path") or "(not in report)")
print("  when:     ", header.get("timestamp") or "?")

exc = body.get("exception") or {}
if exc:
    print("  exception:", exc.get("type"), exc.get("signal"), exc.get("subtype") or "")

term = body.get("termination") or {}
if term:
    print("  termination:", term.get("namespace"), term.get("code"), "|", term.get("indicator") or "")
    for reason in (term.get("reasons") or [])[:2]:
        print("    reason:", reason)

asi = body.get("asi") or {}
for key, msgs in asi.items():
    for msg in (msgs or [])[:3]:
        print("  asi[%s]: %s" % (key, str(msg)[:250]))

# The classification, from the fields rather than from prose that may be wrapped differently.
blob = json.dumps(body)
def has(*pats): return any(re.search(p, blob, re.I) for p in pats)

print()
if has(r"Library not loaded", r"Reason: tried", r"blocked by sandbox"):
    print("  VERDICT: DYLD - a library inside a bundle could not be loaded. A `read` grant is missing,")
    print("           or the bundle path is not the one allowed.")
elif has(r"bootstrap_look_up", r"mach_msg", r"Service not registered", r"MachPortRendezvous"):
    print("  VERDICT: MACH - a Mach service was refused. The `mach` table is missing a name this engine uses.")
elif has(r"kCGError", r"CGSConnection", r"window server", r"NSApplicationMain",
           r"TransformProcessType", r"_RegisterApplication"):
    # Measured frames on 0.4.1: abort <- ___RegisterApplication_block_invoke <- _RegisterApplication
    # <- TransformProcessType. That is the AppKit path that registers a process as a GUI app, and it
    # needs the window server - a com.apple. service Box refuses in every case. So this is a HEADED
    # browser, whatever --headless the caller believes it passed.
    print("  VERDICT: GUI - the browser registered itself as a GUI app and needed the window server,")
    print("           a com.apple. service Box refuses outright. This binary was launched HEADED.")
    print("           Box cannot grant this. Run headless, and do not pass --browser chrome: that")
    print("           channel always selects the full app, while a plain --headless run uses")
    print("           chrome-headless-shell, which Box measured as starting on macOS.")
elif has(r"Check failed", r"CHECK failure", r"DCHECK"):
    print("  VERDICT: START - Chromium own child-process bootstrap failed. Not a policy problem.")
else:
    print("  VERDICT: no signature matched. The raw fields above are what matters; paste them.")

# The crashed thread is where a sandboxed fault usually shows, even when no string matches.
threads = (body.get("threads") or [])
crashed = [t for t in threads if t.get("triggered")]
if crashed:
    print()
    print("  crashed thread frames:")
    for fr in (crashed[0].get("frames") or [])[:8]:
        print("    " + (fr.get("imageIndex") and str(fr.get("imageIndex")) or "") + " "
              + str(fr.get("symbol") or fr.get("symbolLocation") or "")[:120])
'
    printf '\n  full report: %s\n' "$REPORTS/$f"
done <"$TMPDIR/probe-reports.txt"
[ "$found" -eq 1 ] || printf '  no chrome/chromium/firefox/playwright/webkit report in the last few minutes.\n'

if [ "$MODE" = debug ]; then
    say "Get the browser's own output, inside the session"
    cat <<'TIP'
  In a boxed pi session, ask the agent to run:

    DEBUG=pw:browser npx -y @playwright/mcp@latest --headless 2>&1 | head -40

  That prints the browser's stderr directly - the dyld line, or a Mach message - without needing
  a crash report at all. If nothing appears, the server is not reaching the point of launching.
TIP
fi
