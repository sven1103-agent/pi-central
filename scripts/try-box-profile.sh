#!/bin/sh
# Install the example Box profile, point it at THIS machine's provider, validate it, and
# optionally run it.
#
# Pi Central ships no profile. This installs the example so you can try one; everything it
# writes lives under ~/.strands/box/ and ~/.local/bin, which you own.
#
#   sh scripts/try-box-profile.sh               install + validate (keychain, no key in env)
#   sh scripts/try-box-profile.sh --verify      ask pi, inside the box, which models it can see
#   sh scripts/try-box-profile.sh --run         install, validate, then box run
#   sh scripts/try-box-profile.sh --print       show what it would write, change nothing
#   sh scripts/try-box-profile.sh --no-keychain use env:// instead of the keychain plugin
#
# By default it installs the keychain secret source from examples/box-secret-source/, so the
# provider key is read on the host by a program and never enters the box or your environment.
#
# It reads ~/.pi/agent/settings.json and models.json to find YOUR provider. It calls no model
# and prints no key.
set -eu

NAME=pi-central-example
DEST="$HOME/.strands/box/profiles/$NAME"
PLUGIN="$HOME/.strands/box/plugins/keychain"
BIN="$HOME/.local/bin"
CFG="$HOME/.config/pi-central"
REPO=$(cd "$(dirname "$0")/.." && pwd)
SRC="$REPO/examples/box-profile"
KCSRC="$REPO/examples/box-secret-source/keychain"
MODE=install
USE_KEYCHAIN=1

for arg in "$@"; do
    case $arg in
        --run) MODE=run ;;
        --verify) MODE=verify ;;
        --print) MODE=print ;;
        --no-keychain) USE_KEYCHAIN=0 ;;
        -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) printf 'unknown argument: %s\n' "$arg" >&2; exit 2 ;;
    esac
done

say() { printf '%s\n' "$*"; }
die() { printf 'try-box-profile: %s\n' "$*" >&2; exit 1; }
PI_BIN=$(command -v pi 2>/dev/null) || die 'no pi on PATH'
PI_REAL=$(readlink -f "$PI_BIN" 2>/dev/null || echo "$PI_BIN")
PI_SHEBANG=$(head -1 "$PI_REAL" 2>/dev/null || echo "")

case $PI_SHEBANG in
    *node*)
        say "pi        $PI_REAL"
        ;;
    *)
        say "pi        $PI_REAL"
        say "          starts with: $PI_SHEBANG"
        die '@box/pi needs a pi whose executable folder holds cli.js, which an npm install provides. Pi managed installer puts a shell launcher on PATH instead, and the pack then stops with: agent.command.2: tool.pi.root names no [tool.pi] with a program that this host has. Reinstall pi from npm, or use another agent pack.'
        ;;
esac

ROOT=$(dirname "$PI_REAL")
[ -f "$ROOT/cli.js" ] || die "no cli.js in $ROOT; @box/pi needs <root>/cli.js"
say "          root $ROOT, cli.js present"
SETTINGS="$HOME/.pi/agent/settings.json"
MODELS="$HOME/.pi/agent/models.json"

# Every provider this machine can reach, not just the default one. A box session that knows one
# provider is locked to it: if that host goes down mid-session there is nothing to switch to.
#
# Measured, and the reason each provider needs its own entry here:
#   - a provider DECLARED in models.json works once it carries an apiKey stand-in
#   - openrouter's models are BUILT INTO pi and need nothing declared, but the provider still
#     needs an auth entry or pi considers it unusable
#   - a provider whose models arrive through a PI EXTENSION cannot work: @box/pi filters
#     settings.json through a 13-key keep allowlist that drops both "extensions" and
#     "litellm-autodiscover", so the extension never runs
#   - a provider with no "models" and no extension must be pinned by hand, with "api" set;
#     measured, a hand-declared provider without "api" reports no models at all
INVENTORY=
if [ -f "$MODELS" ]; then
    INVENTORY=$(python3 - "$MODELS" "$SETTINGS" "$HOME/.pi/agent/auth.json" <<'PY' 2>/dev/null || true
import json, sys
from urllib.parse import urlparse

m = json.load(open(sys.argv[1]))
try:
    auth = json.load(open(sys.argv[3]))
except Exception:
    auth = {}
try:
    st = json.load(open(sys.argv[2]))
except Exception:
    st = {}
providers = m.get("providers") or {}

def host_of(name, p):
    base = p.get("baseUrl")
    if not base and name == "litellm":
        base = (st.get("litellm-autodiscover") or {}).get("baseUrl")
    return (urlparse(base).hostname or "") if base else ""

# Providers named only in auth.json are BUILT INTO pi (openrouter is 377 models and no
# models.json entry). They need a route and a stand-in or pi treats them as unusable.
BUILTIN_HOSTS = {"openrouter": "openrouter.ai", "anthropic": "api.anthropic.com",
                 "openai": "api.openai.com", "google": "generativelanguage.googleapis.com"}

for name, p in providers.items():
    host = host_of(name, p)
    if not host:
        continue
    n = len(p.get("models") or [])
    if n:
        print("declared|%s|%s|%d" % (name, host, n))
    elif name == "litellm":
        # Discovered at start-up by an extension the pack drops. Pinning is the only way in, and
        # it needs api = "openai-completions" or pi reports no models.
        print("pin|%s|%s|0" % (name, host))
    else:
        print("builtin|%s|%s|0" % (name, host))

for name in auth:
    if name in providers or name == "llama.cpp":
        continue
    host = BUILTIN_HOSTS.get(name)
    if host:
        print("builtin|%s|%s|0" % (name, host))
PY
    )
fi

# A provider discovered by an extension has no models in models.json, so the box would have
# nothing to list. Ask the OUTSIDE pi for its model list - it is the only thing that knows, and its
# output is the truth the box has to reproduce. Captured here, once, at install time.
# Your auth.json holds !security commands, and running THOSE makes macOS ask for the login
# keychain - for a model list this script only reads. The lookup below names the keychain FILE, so
# it reads the agent keychain directly and shows no dialog.
PINNED_MODELS=
for _p in $(printf '%s\n' "$INVENTORY" | awk -F'|' '$1=="pin" {print $2}'); do
    _key=$("$BIN/keychain-secret-agent" "$_p" 2>/dev/null || true)
    _base=$(python3 -c 'import json,sys; st=json.load(open(sys.argv[1])); print((st.get("litellm-autodiscover") or {}).get("baseUrl") or "")' "$SETTINGS" 2>/dev/null || true)
    if [ -z "$_key" ] || [ -z "$_base" ]; then
        say "models    $_p: needs its keychain item and a baseUrl; declare its models by hand"
        continue
    fi
    # One authenticated GET. The ids are all this needs; no pi, no dialog, no secret written.
    _ids=$(curl -s --max-time 15 -H "Authorization: Bearer $_key" "${_base%/}/v1/models" 2>/dev/null \
           | python3 -c 'import json,sys; print(chr(10).join(m["id"] for m in (json.load(sys.stdin).get("data") or []) if m.get("id")))' 2>/dev/null || true)
    if [ -z "$_ids" ]; then
        say "models    $_p: the endpoint listed no models; declare them by hand"
        continue
    fi
    say "models    $_p: $(printf '%s\n' "$_ids" | wc -l | tr -d ' ') models listed by the endpoint"
    # provider|model, and NO third field: the endpoint gives ids only, so there is no context to
    # carry. A "||" here put the model id in the context column and every row was dropped.
    PINNED_MODELS="$PINNED_MODELS$(printf '%s\n' "$_ids" | awk -v p="$_p" '{print p"|"$0}')"
done

PROVIDERS=$(printf '%s\n' "$INVENTORY" | awk -F'|' 'NF>2 {print $2}' | tr '\n' ' ')

P_NAME=; P_MODEL=; P_HOST=
if [ -f "$SETTINGS" ] && [ -f "$MODELS" ]; then
    P_NAME=$(python3 -c "
import json,sys
s=json.load(open(sys.argv[1])); m=json.load(open(sys.argv[2]))
d=s.get('defaultProvider')
ps=m.get('providers') or {}
print(d if d in ps else (next(iter(ps), '')))
" "$SETTINGS" "$MODELS" 2>/dev/null || true)
    P_MODEL=$(python3 -c "
import json,sys
s=json.load(open(sys.argv[1]))
print(s.get('defaultModel') or '')
" "$SETTINGS" 2>/dev/null || true)
    P_HOST=$(printf '%s\n' "$INVENTORY" | awk -F'|' -v n="$P_NAME" '$2==n {print $3}')
fi

if [ -n "$PROVIDERS" ]; then
    say "providers $PROVIDERS"
else
    say "providers (none found in ~/.pi/agent)"
fi

# litellm's models come from an extension the pack drops. Say so once, plainly.
printf '%s\n' "$INVENTORY" | grep -q '^pin|' && {
    say "          NOTE: a provider discovered by a pi extension is pinned by hand instead, because"
    say "          @box/pi filters settings.json and drops the extension. Its models are listed in"
    say "          models.json, so they are reachable in a box."
}

# Which providers have a keychain item. One route per provider, each with its own item, so a
# provider that goes down can be replaced at run time by another that already holds a credential.
AGENT_KEYCHAIN="$HOME/.agent/agent.keychain-db"
KEYCHAIN_ITEMS=
if [ "$USE_KEYCHAIN" = 1 ] && [ -x /usr/bin/security ]; then
    for _p in $PROVIDERS; do
        # The FILE is named, never left to the search list: without it, security walks the list,
        # reaches the login keychain, and macOS puts a password dialog in front of the user for a
        # question this script only needs a yes/no answer to.
        if /usr/bin/security find-generic-password -s "$_p" "$AGENT_KEYCHAIN" >/dev/null 2>&1; then
            KEYCHAIN_ITEMS="$KEYCHAIN_ITEMS $_p"
        else
            say "keychain  no item named $_p; its route will be omitted"
        fi
    done
    KEYCHAIN_ITEMS=${KEYCHAIN_ITEMS# }
fi
KC_OK=0
[ -n "$KEYCHAIN_ITEMS" ] && KC_OK=1


# The installed reader must default to the AGENT keychain FILE. The example leaves
# PI_CENTRAL_KEYCHAIN unset on purpose, so a reader copied by hand uses the search list - and the
# search list reaches the login keychain, which is what put a password dialog in front of every run.
# A default that names the file reads that file directly and asks for nothing.
reader() {
    sed 's|^file=${PI_CENTRAL_KEYCHAIN:-}$|file=${PI_CENTRAL_KEYCHAIN:-$HOME/.agent/agent.keychain-db}|' "$KCSRC/keychain-secret"
}

plugin_toml() {
    {
        echo "# Reads an item from this host agent keychain, for a Strands Box profile."
        echo "#"
        echo "# The reader runs on THIS host, outside the box, with this user session. Nothing inside"
        echo "# the box is granted a keychain. Generated by scripts/try-box-profile.sh."
        echo "[plugin]"
        echo "name    = \"keychain\""
        echo "version = 1"
        echo "kind    = \"secret-source\""
        echo "scheme  = \"keychain\""
        echo ""
        echo "[inputs.keychain.reader]"
        echo "description = \"The reader that prints one agent-keychain item to stdout.\""
        echo "type        = \"program\""
        echo "program     = \"keychain-secret-agent\""
        echo ""
        echo "[run]"
        echo "command = [\"\${{ inputs.keychain.reader }}\", \"{ref}\"]"
        echo ""
        echo "[protect]"
        echo "paths = [\"\${{ home }}/.agent\", \"\${{ home }}/Library/Keychains\"]"
    }
}

# One route per provider that holds a keychain item. A route is what makes Box substitute the real
# key on the wire, so a provider without one reaches its host with the stand-in and is refused.
routes_toml() {
    for _p in $KEYCHAIN_ITEMS; do
        _h=$(printf '%s\n' "$INVENTORY" | awk -F'|' -v n="$_p" '$2==n {print $3}')
        [ -n "$_h" ] || continue
        printf '[egress.%s]\n' "$_p"
        printf 'destinations = ["%s"]\n' "$_h"
        printf 'secret.ref   = "keychain://%s"\n' "$_p"
        printf 'secret.env   = "%s"\n' "$(printf '%s' "$_p" | tr 'a-z' 'A-Z' | tr -c 'A-Z0-9' '_')_API_KEY"
        printf '\n'
    done
}

profile_toml() {
    if [ "$KC_OK" = 1 ]; then
        plugins='plugins = ["keychain"]'
    else
        plugins='plugins = []'
    fi
    # No --model here. Pinning one provider at start-up locks the session to it, and a provider
    # that goes offline mid-session then leaves nothing to switch to; the stand-ins and routes
    # above put every provider in the picker instead.
    awk -v plugins="$plugins" '
        /^packs *= /     { print; print plugins; next }
        /^agent-args = / { next }
        /^# \[egress\.model\]/ { skip = 1; next }
        skip && /^$/     { skip = 0; print "@@ROUTES@@"; next }
        skip             { next }
        { print }
    ' "$SRC/profile.toml" | while IFS= read -r _line; do
        if [ "$_line" = "@@ROUTES@@" ]; then
            routes_toml
        else
            printf '%s\n' "$_line"
        fi
    done
}

if [ "$MODE" = print ]; then
    say ""
    say "--- would write $DEST/profile.toml ---"
    profile_toml
    say ""
    say "--- would copy $DEST/policy.dw ---"
    cat "$SRC/policy.dw"
    if [ "$KC_OK" = 1 ]; then
        say ""
        say "--- would write $PLUGIN/plugin.toml and $BIN/keychain-secret-agent ---"
        plugin_toml
    fi
    exit 0
fi

mkdir -p "$DEST"
profile_toml > "$DEST/profile.toml"
cp "$SRC/policy.dw" "$DEST/policy.dw"

# Homebrew's node opens its own OpenSSL config at startup, and the box does not grant it. This is a
# LOCAL overlay: the path encodes one machine's prefix, one formula version and one build's compiled
# OPENSSLDIR, so it belongs here and never in the example. docs/POLICY.md says why, and
# scripts/check-profile-portability.mjs refuses such a path in the baseline.
SSL_CNF=/opt/homebrew/etc/openssl@4/openssl.cnf
if [ -f "$SSL_CNF" ]; then
    cat >> "$DEST/profile.toml" <<OVERLAY

# --- LOCAL OVERLAY: this machine only ------------------------------------------------
#
# Homebrew's node opens its own OpenSSL config at startup. Four local facts are in this path -
# the prefix, the formula version, the layout, and this build's OPENSSLDIR - so it lives in YOUR
# profile and not in the example. If node stops starting after an upgrade, look here first.

[agent.filesystem]
read = ["$SSL_CNF"]
OVERLAY
    say "overlay   $SSL_CNF (this machine only)"
fi
# pi needs to know its providers. The @box/pi pack copies settings.json through a keep allowlist
# that drops defaultProvider and defaultModel, and it does not copy models.json at all - so the
# agent starts with no models and says "No models available".
#
# models.json holds NO secret on this machine (keys live in auth.json), so the shape is copied and
# the one field that matters is swapped: apiKey becomes a NON-SECRET STAND-IN, which Box replaces
# with the real credential on every request that reaches the route. The real key never enters the
# box.
#
# A stand-in is used rather than an env reference because pi resolves an env reference from the
# AGENT's environment, and getting the route's secret into that environment is a second mechanism
# that can fail on its own. Measured: with a literal stand-in pi lists 26 models and the requested
# model with the variable ABSENT entirely - so the route and the keychain do not have to deliver
# anything to the agent for pi to start.
if [ -f "$MODELS" ]; then
    mkdir -p "$CFG"
    python3 - "$MODELS" "$CFG/models.json" "$SETTINGS" "$INVENTORY" "$PINNED_MODELS" <<'PY'
import json, sys
src, out, settings, inventory, pinned_rows = sys.argv[1:6]

def to_tokens(s):
    s = s.strip()
    mult = 1
    if s.endswith("K"): mult, s = 1000, s[:-1]
    elif s.endswith("M"): mult, s = 1000000, s[:-1]
    try:
        return int(float(s) * mult)
    except ValueError:
        return None

# provider|model|context. The context is optional: /v1/models lists ids only, so a row from the
# endpoint has an empty one and pi falls back to its own default rather than a guessed window.
captured = {}
for row in pinned_rows.splitlines():
    parts = row.split("|")
    if len(parts) < 2:
        continue
    name = parts[0].strip()
    ident = parts[1].strip()
    if not name or not ident:
        continue
    ctx = to_tokens(parts[2]) if len(parts) > 2 and parts[2].strip() else None
    m = {"id": ident}
    if ctx:
        m["contextWindow"] = ctx
    captured.setdefault(name, []).append(m)
d = json.load(open(src))
providers = d.get('providers') or {}

# litellm is discovered at start-up by an extension the pack drops. Pin it by hand instead, and
# give it "api": measured, a hand-declared provider without "api" reports no models at all.
pinned = {row.split('|')[1] for row in inventory.splitlines() if row.startswith('pin|')}
for name in pinned:
    p = providers.get(name) or {}
    p.setdefault('api', 'openai-completions')
    if not p.get('baseUrl'):
        st = json.load(open(settings))
        base = (st.get('litellm-autodiscover') or {}).get('baseUrl')
        if base:
            p['baseUrl'] = base.rstrip('/') + '/v1'
    if not p.get('models') and captured.get(name):
        p['models'] = captured[name]
    providers[name] = p

for name, p in providers.items():
    if p.get('models'):
        p['apiKey'] = 'pi-central-box-standin'

json.dump({'providers': providers}, open(out, 'w'), indent=2)
PY
    say "models    $CFG/models.json (stand-in on every declared provider)"
    cat >> "$DEST/profile.toml" <<OVERLAY

# --- provider definitions ---
#
# The pack copies settings.json through a keep allowlist that does not carry the provider or the
# model, and it does not copy models.json at all, so pi would start with no models.
#
# sync = true because an ordinary copy is taken ONCE and never replaced: a provider change would
# otherwise keep the first run\'s file, and pi would report the model as missing.

[[storage.files]]
source = "$CFG/models.json"
target = "agent/models.json"
sync   = true

[[storage.files]]
source = "$CFG/auth.json"
target = "agent/auth.json"
sync   = true
OVERLAY
fi

# --- auth.json, sanitised ---------------------------------------------------------------
#
# pi's key precedence puts a stored auth.json credential ABOVE a models.json apiKey, so an entry
# with a !command wins and the command cannot run in a box - measured: with the command entry in
# place the provider lists 0 models, and with the entry removed it lists all 26 from models.json.
#
# A literal key is a different matter: the box would then hand the agent a real credential,
# which is what the core profile spends its denies preventing. So every entry that holds a
# secret is dropped, and the provider gets its own entry holding a NON-SECRET stand-in.
if [ -f "$HOME/.pi/agent/auth.json" ]; then
    mkdir -p "$CFG"
    python3 - "$HOME/.pi/agent/auth.json" "$CFG/auth.json" <<'PY'
import json, sys
src = json.load(open(sys.argv[1]))
out = {}
for name, value in src.items():
    if not isinstance(value, dict):
        continue
    key = value.get('key')
    if isinstance(key, str) and (key.startswith('!') or not key.startswith('$')):
        continue  # a host command cannot run in a box; a literal is a real secret
    out[name] = value
json.dump(out, open(sys.argv[2], 'w'), indent=2)
print(', '.join(out) if out else '(none)')
PY
    # An entry for the provider, holding a NON-SECRET stand-in. Two reasons it is here and not
    # only in models.json: pi reads auth.json first, and an entry with an EMPTY key suppresses
    # models.json entirely - measured, 0 models instead of 26. A literal stand-in avoids both.
    python3 - "$CFG/auth.json" "$INVENTORY" <<'PY'
import json, os, sys
path, inventory = sys.argv[1], sys.argv[2]
names = [r.split("|")[1] for r in inventory.splitlines() if r.count("|") >= 2]
d = json.load(open(path)) if os.path.exists(path) else {}
for name in names:
    d[name] = {"type": "api_key", "key": "pi-central-box-standin"}
json.dump(d, open(path, 'w'), indent=2)
PY
    say "auth      $CFG/auth.json (secret-bearing entries dropped, provider gets a stand-in)"
fi

say "installed $DEST"

if [ "$KC_OK" = 1 ]; then
    mkdir -p "$PLUGIN" "$BIN"
    reader > "$BIN/keychain-secret-agent"
    chmod +x "$BIN/keychain-secret-agent"
    plugin_toml > "$PLUGIN/plugin.toml"
    say "installed $BIN/keychain-secret-agent and $PLUGIN/plugin.toml"
    N=$("$BIN/keychain-secret-agent" "$P_NAME" 2>/dev/null | wc -c | tr -d ' ')
    if [ "${N:-0}" -gt 1 ]; then
        say "reader    $P_NAME: $N bytes (count only, never the value)"
    else
        say "reader    WARNING: no bytes returned"
    fi
fi


# --- 5. a self-audit, so a known-bad line never reaches box ----------------------------------
#
# Each rule below cost a run to learn, so each is checked here rather than remembered.
AUDIT_FAIL=0
audit() { say "audit     FAIL: $*"; AUDIT_FAIL=1; }

if grep -q 'OPENCODE-GO-PRIVATE\|-[A-Z][A-Z]*_API_KEY' "$DEST/profile.toml" 2>/dev/null; then
    audit "a variable name holds a dash; box reserves those"
fi
# A copy source may not be in the project, the box home, or a write grant.
# ~/.config/pi-central is none of those, so name the two forbidden places rather than any
# absolute path: an earlier version of this rule flagged every /Users/... source.
if grep -qE 'source = "[^"]*(/\.strands/|\.pi/agent)' "$DEST/profile.toml" 2>/dev/null; then
    audit "a storage source is in the box home or the agent dir, which are refused"
fi
if grep -q 'program *= *"/' "$PLUGIN/plugin.toml" 2>/dev/null; then
    audit "a plugin program is a path; box wants a name"
fi
if awk '/^\[/ {t=1} /^agent-args|^plugins|^packs|^policies/ {if (t) {print; exit 1}}' "$DEST/profile.toml" 2>/dev/null; then
    :
else
    audit "a top-level key follows a [table], so TOML sinks it"
fi
if [ "$AUDIT_FAIL" != 0 ]; then
    die 'the generated profile fails a rule this script already knows. Fix the generator, not the file.'
fi
say 'audit     no known-bad line in the generated profile'

cd "$REPO"
if box profile show "$NAME" >/tmp/try-box-show.txt 2>&1; then
    say "validated  box profile show $NAME"
else
    say ""
    say "box REFUSED the profile:"
    sed 's/^/  /' /tmp/try-box-show.txt
    die 'fix the message above, then run this again'
fi

say ""
say "Pi Central will use it when:"
say "  PI_CENTRAL_BOX_PROFILE=$NAME"

# --- 6. verify, inside the box, that pi can see every provider -----------------------------
#
# One question, and only pi can answer it: does the box's pi list the models this machine uses? A
# validated profile, a route and a working keychain reader can all be right while pi still reports
# no models, so this asks pi itself under the same pack, env and agent directory a run uses.
if [ "$MODE" = verify ]; then
    say ""
    if [ -z "$PROVIDERS" ]; then
        die 'no provider was found in ~/.pi/agent, so the box reaches no model.'
    fi
    say "verifying inside the box: $PROVIDERS"
    # Storage is a cache that survives every install and an ordinary copy is taken once, so a
    # stale models.json cannot be what a failure reports.
    box profile reset "$NAME" >/dev/null 2>&1 || true
    ERR=$(mktemp)
    OUT=$(box run "$NAME" -- --list-models 2>"$ERR") || true
    MISSING=
    SUMMARY=
    for _p in $PROVIDERS; do
        _n=$(printf '%s\n' "$OUT" | awk -v n="$_p" '$1==n' | wc -l | tr -d ' ')
        if [ "$_n" -gt 0 ]; then
            SUMMARY="$SUMMARY  $_p: $_n models\n"
        else
            MISSING="$MISSING $_p"
        fi
    done
    if [ -z "$MISSING" ]; then
        say ""
        say "PASS  every provider is reachable inside the box"
        printf "$SUMMARY" | sed 's/^/      /'
        say ""
        say "      Each provider holds a stand-in, never a key: Box replaces it with the real"
        say "      credential on the wire, read from the keychain on this host. Any of them can be"
        say "      chosen at run time, so a provider that goes offline is not a dead end."
    else
        say ""
        say "FAIL  not listed inside the box:$MISSING"
        say ""
        printf '%s\n' "$OUT" | head -20 | sed 's/^/      /'
        say ""
        if grep -qi 'no models available\|api key' "$ERR" 2>/dev/null; then
            say "      box also reported:"
            grep -i 'no models available\|api key' "$ERR" | head -4 | sed 's/^/      /'
            say ""
        fi
        say "      In order of likelihood:"
        say "        1. storage still holds an older agent directory - the reset above should"
        say "           prevent it, so this points at the reset having failed"
        say "        2. auth.json in the box has an entry with an EMPTY key, which suppresses"
        say "           models.json entirely - measured: 0 models instead of 26"
        say "        3. models.json in the box does not name the provider, or names it with no"
        say "           models - a provider discovered by an extension must be pinned by hand"
        rm -f "$ERR"
        die 'paste the output above'
    fi
    rm -f "$ERR"
    exit 0
fi

if [ "$MODE" = run ]; then
    say ""
    if [ -z "$P_HOST" ]; then
        die 'no provider route was written, so the box reaches no model.'
    fi
    say "box run $NAME"
    exec box run "$NAME"
fi
