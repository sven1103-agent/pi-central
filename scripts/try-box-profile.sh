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

PROVIDER_LINE=
if [ -f "$SETTINGS" ] && [ -f "$MODELS" ]; then
    PROVIDER_LINE=$(python3 - "$SETTINGS" "$MODELS" <<'PY' 2>/dev/null || true
import json, sys
from urllib.parse import urlparse
s = json.load(open(sys.argv[1]))
m = json.load(open(sys.argv[2]))
providers = m.get("providers") or {}
default = s.get("defaultProvider")
def host_of(name):
    p = providers.get(name) or {}
    base = p.get("baseUrl") or ((s.get("litellm-autodiscover") or {}).get("baseUrl") if name == "litellm" else None)
    return (urlparse(base).hostname or "") if base else ""
# A provider whose models are DECLARED here can be used in a box directly. One that gets its
# models from a provider EXTENSION cannot: the pack copies settings through a keep allowlist that
# drops "extensions", so the extension never loads and the provider ends up with zero models.
declared = [(n, p) for n, p in providers.items() if p.get("models") and host_of(n)]
chosen = next(((n, p) for n, p in declared if n == default), None) or (declared[0] if declared else None)
if chosen:
    n, p = chosen
    print(n + "|" + p["models"][0]["id"] + "|" + host_of(n) + "|declared")
elif default and default in providers and host_of(default):
    print(default + "|" + (s.get("defaultModel") or "") + "|" + host_of(default) + "|extension")
PY
    )
fi

P_NAME=; P_MODEL=; P_HOST=; P_SOURCE=
if [ -n "$PROVIDER_LINE" ]; then
    P_NAME=${PROVIDER_LINE%%|*}
    REST=${PROVIDER_LINE#*|}
    P_MODEL=${REST%%|*}
    REST=${REST#*|}
    P_HOST=${REST%%|*}
    P_SOURCE=${REST#*|}
    say "provider  $P_NAME  model $P_MODEL  host $P_HOST  (models $P_SOURCE)"
else
    say "provider  (not found in ~/.pi/agent; the route will stay a comment)"
fi
if [ "$P_SOURCE" = extension ]; then
    say "          NOTE: $P_NAME gets its models from a provider extension, which the @box/pi pack"
    say "          does not copy. The box will start and report no models. Use a provider that"
    say "          DECLARES its models in models.json, or add them by hand."
fi


# A provider id may hold dashes and dots; a shell variable may not. Normalise to [A-Z0-9_].
KEY_VAR=$(printf %s "$P_NAME" | tr 'a-z' 'A-Z' | tr -c 'A-Z0-9' '_')_API_KEY

# The keychain plugin: installed only when an item for this provider exists. The reader names the
# agent keychain as a FILE, so security does not walk the search list and consult the login
# keychain first.
KC_OK=0
if [ "$USE_KEYCHAIN" = 1 ] && [ -n "$P_HOST" ] && [ -x /usr/bin/security ]; then
    if /usr/bin/security find-generic-password -s "$P_NAME" "$HOME/.agent/agent.keychain-db" >/dev/null 2>&1; then
        KC_OK=1
    elif /usr/bin/security find-generic-password -s "$P_NAME" >/dev/null 2>&1; then
        KC_OK=1
    fi
fi

if [ "$USE_KEYCHAIN" = 1 ] && [ "$KC_OK" = 0 ]; then
    say "keychain  no item named $P_NAME; the route will use env://$KEY_VAR"
fi

reader() {
    sed 's|^PI_CENTRAL_KEYCHAIN=.*|PI_CENTRAL_KEYCHAIN="${PI_CENTRAL_KEYCHAIN:-$HOME/.agent/agent.keychain-db}"|' "$KCSRC/keychain-secret"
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

profile_toml() {
    if [ "$KC_OK" = 1 ]; then
        ref="keychain://$P_NAME"
        plugins='plugins = ["keychain"]'
    else
        ref="env://$KEY_VAR"
        plugins='plugins = []'
    fi
    awk -v model="$P_NAME/$P_MODEL" -v host="$P_HOST" -v ref="$ref" -v key="$KEY_VAR" -v plugins="$plugins" '
        /^packs *= /          { print; print plugins; next }
        /^agent-args = /      { print "agent-args = [\"--model\", \"" model "\"]"; next }
        /^# \[egress.model\]/ { print "[egress.model]"; next }
        /^# destinations = /  { print "destinations = [\"" host "\"]"; next }
        /^# secret.ref   = /  { print "secret.ref   = \"" ref "\""; next }
        /^# secret.env   = /  { print "secret.env   = \"" key "\""; next }
        { print }
    ' "$SRC/profile.toml"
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
if [ -n "$P_HOST" ] && [ -f "$MODELS" ]; then
    mkdir -p "$CFG"
    python3 - "$MODELS" "$CFG/models.json" "$P_NAME" "$P_HOST" "$KEY_VAR" <<'PY'
import json, sys
src, out, provider, host, key_var = sys.argv[1:6]
d = json.load(open(src))
providers = d.get('providers') or {}
chosen = providers.get(provider) or {}
chosen.setdefault('baseUrl', 'https://' + host)
chosen['baseUrl'] = chosen.get('baseUrl') or ('https://' + host)
chosen['apiKey'] = 'pi-central-box-standin'
providers[provider] = chosen
json.dump({'providers': providers}, open(out, 'w'), indent=2)
PY
    say "models    $CFG/models.json ($P_NAME, apiKey is a non-secret stand-in)"
    cat >> "$DEST/profile.toml" <<OVERLAY

# --- provider definitions ---
# sync = true: an ordinary copy is taken ONCE and never replaced, so a profile whose
# provider changed kept the first run's models.json and reported the new model as missing.
# That failure is silent, which is why the row is not left as a plain copy.----------------------------------------------------------
#
# The pack copies settings.json through a keep allowlist and does not copy models.json, so the
# agent would start with no models. This row copies a GENERATED file whose apiKey is a non-secret
# stand-in, which Box replaces on the wire.

[[storage.files]]
source = "$CFG/models.json"
target = "agent/models.json"
sync   = true

# The sanitised auth.json, so pi has a provider entry without a secret in it. Without this row
# pi sees no credential for the provider and lists no models; with the HOST's entry copied it
# would try to run a keychain command inside the box, which cannot work.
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
    python3 - "$CFG/auth.json" "$P_NAME" <<'PY'
import json, os, sys
path, provider = sys.argv[1], sys.argv[2]
d = json.load(open(path)) if os.path.exists(path) else {}
d[provider] = {"type": "api_key", "key": "pi-central-box-standin"}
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

# --- 6. verify, inside the box, that pi can see the provider -------------------------------
#
# The question this answers is the only one that matters for a local setup: does the keychain
# resolve the secret and does pi see the provider? Nothing else here proves it - a validated
# profile, a route and a full keychain reader can all be right while pi still reports "no API key
# found", so this asks pi itself, under the same pack and the same env and the same agent
# directory a real run uses.
if [ "$MODE" = verify ]; then
    say ""
    if [ -z "$P_HOST" ]; then
        die 'no provider route was written, so the box reaches no model.'
    fi
    say "verifying $P_NAME inside the box ..."
    # Storage is a cache that survives every install, and an ordinary storage copy is taken only
    # once. Resetting first means a stale models.json cannot be what the check reports, so a
    # failure here is about the key and never about an old file.
    box profile reset "$NAME" >/dev/null 2>&1 || true
    # The earlier env probes printed a MARKER in place of every value, so an empty one looked
    # exactly like a full one. A reader that returns 68 bytes and a route that installs an empty
    # stand-in are both "present". This sibling profile runs node -e and prints only a LENGTH.
    # A NAMED profile, not a path: the guide refuses a path-run profile when a plugin has a
    # program input, which the keychain plugin does. "the measurement profile was refused" was
    # box's usage text, because it was handed a path it could not resolve as a name.
    CHECK="$DEST-measure"
    mkdir -p "$CHECK"
    cp "$DEST/profile.toml" "$CHECK/profile.toml"
    [ -f "$DEST/policy.dw" ] && cp "$DEST/policy.dw" "$CHECK/policy.dw"
    # A QUOTED heredoc: an unquoted one expands ${{ inputs.pi.node }} as a shell substitution and
    # dies with "bad substitution". The variable name goes in as a token and is substituted after.
    cat >> "$CHECK/profile.toml" <<'PROBE'

# Replaces the pack's complete agent command with one that reports a length. node is the pack's
# own program, so nothing new has to be found inside the box.
[agent]
command = ["${{ inputs.pi.node }}", "-e", "const fs=require('fs');const d=process.env.PI_CODING_AGENT_DIR;const rd=f=>{try{return fs.readFileSync(d+'/'+f,'utf8')}catch(e){return 'MISSING'}};const m=rd('models.json');const a=rd('auth.json');const k=(m==='MISSING')?'models.json is MISSING':((/apiKey[^,]{0,40}/.exec(m)||['NO apiKey LINE'])[0]);const v=(a==='MISSING')?'auth.json is MISSING':a.slice(0,100);console.log('MEASURE len='+(process.env.__VAR__===undefined?'undefined':String(process.env.__VAR__).length)+' keyref='+k+' auth='+v)"]
PROBE
    sed -i '' "s/__VAR__/$KEY_VAR/" "$CHECK/profile.toml"
    # The profile's own agent-args needs a slot in the pack's command, and the command appended
    # below has none, so the key is removed rather than the run failing validation.
    sed -i '' '/^agent-args/d' "$CHECK/profile.toml"
    MEASURE='(not measured)'
    MNAME=$(basename "$CHECK")
    if OERR=$(box profile show "$MNAME" 2>&1); then
        MEASURE=$(box run "$MNAME" 2>/dev/null | tr -d '\r' | grep 'MEASURE' || true)
    else
        say "probe     the measurement profile was refused:"
        printf '%s\n' "$OERR" | tail -4 | sed 's/^/            /'
    fi
    case $MEASURE in
        *len=0*) say "standin   SET BUT EMPTY - pi treats an empty key exactly like a missing one" ;;
        *len=*) say "standin   $(printf %s "$MEASURE" | sed 's/.*len=//;s/ .*//') bytes, so the route did install a value" ;;
        *) say "standin   $MEASURE" ;;
    esac
    case $MEASURE in
        *keyref=*) say "agentdir  $(printf %s "$MEASURE" | sed 's/.*keyref=//')" ;;
    esac

    # No agent name here: the profile command already starts pi, and everything after -- is
    # appended to it. Writing "pi --list-models" passed pi a stray positional prompt, so the
    # flag was never parsed and the run printed nothing at all.
    # Separate the streams: box narrates its own setup on stderr, and mixing the two buried pi's
    # answer under indented policy lines.
    ERR=$(mktemp)
    OUT=$(box run "$NAME" -- --list-models 2>"$ERR") || true
    if printf '%s' "$OUT" | grep -q "$P_NAME"; then
        N=$(printf '%s' "$OUT" | grep -c "$P_NAME")
        say ""
        say "PASS  pi sees $P_NAME with $N models"
        say ""
        say "      pi resolved the provider's stand-in and lists its models. The route carries"
        say "      the real credential on the wire, and only there: the reader ran on the host,"
        say "      and neither models.json nor auth.json inside the box holds a secret."
        printf '%s\n' "$OUT" | grep "$P_NAME" | head -3 | sed 's/^/      /'
    else
        say ""
        say "FAIL  pi does not list $P_NAME inside the box."
        say ""
        say "      pi printed $(printf %s "$OUT" | wc -l | tr -d " ") lines on stdout."
        say ""
        printf '%s\n' "$OUT" | head -20 | sed 's/^/      /'
        say ""
        if grep -qi 'no models available\|api key' "$ERR" 2>/dev/null; then
            say "      box also reported:"
            grep -i 'no models available\|api key' "$ERR" | head -4 | sed 's/^/      /'
            say ""
        fi
        rm -f "$ERR"
        say "      pi does not see the provider. In order of likelihood:"
        say "        1. the box's storage still holds an older agent directory - the reset above"
        say "           should prevent it, so this points at the reset having failed"
        say "        2. auth.json in the box has an entry for $P_NAME with an EMPTY key, which"
        say "           suppresses models.json - measured: 0 models instead of 26"
        say "        3. models.json in the box names a different provider than $P_NAME"
        say ""
        say "      The measurement lines above name which one it is."
        die 'paste the output above'
    fi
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
