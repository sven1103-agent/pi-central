#!/bin/sh
# Install the example Box profile, point it at THIS machine's model provider, validate it, and
# optionally run it.
#
# Pi Central ships no profile. This installs the example so you can try one; everything it
# writes lives under ~/.strands/box/profiles/, which you own.
#
#   sh scripts/try-box-profile.sh            install + validate
#   sh scripts/try-box-profile.sh --run      install, validate, then box run
#   sh scripts/try-box-profile.sh --print    show what it would write, change nothing
#
# It reads ~/.pi/agent/settings.json and models.json to find YOUR provider. It calls no model
# and prints no key.
set -eu

NAME=pi-central-example
DEST="$HOME/.strands/box/profiles/$NAME"
REPO=$(cd "$(dirname "$0")/.." && pwd)
SRC="$REPO/examples/box-profile"
MODE=install

for arg in "$@"; do
    case $arg in
        --run)   MODE=run ;;
        --print) MODE=print ;;
        -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) printf 'unknown argument: %s\n' "$arg" >&2; exit 2 ;;
    esac
done

say() { printf '%s\n' "$*"; }
die() { printf 'try-box-profile: %s\n' "$*" >&2; exit 1; }

# --- 1. the thing that decides whether any of this works ----------------------------------
#
# @box/pi resolves the agent through tool.pi.root - the folder of the discovered pi - and runs
# <root>/cli.js. That holds for an npm install. Pi's managed installer puts a /bin/sh launcher
# on PATH instead, whose folder carries the version in its name.

PI_BIN=$(command -v pi 2>/dev/null) || die "no pi on PATH"
PI_REAL=$(readlink -f "$PI_BIN" 2>/dev/null || echo "$PI_BIN")
PI_SHEBANG=$(head -1 "$PI_REAL" 2>/dev/null || echo "")

case $PI_SHEBANG in
    *node*)
        say "pi        $PI_REAL  (node script - @box/pi can start this)" ;;
    *)
        say "pi        $PI_REAL"
        say "          starts with: $PI_SHEBANG"
        die "the @box/pi pack needs a pi whose executable folder holds cli.js, which an npm install provides. Pi managed installer puts a shell launcher on PATH instead, and the pack then stops with: agent.command.2: tool.pi.root names no [tool.pi] with a program that this host has. Reinstall pi from npm, or use another agent pack." ;;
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
provider = s.get("defaultProvider")
model = s.get("defaultModel")
base = ((s.get("litellm-autodiscover") or {}).get("baseUrl")
        or ((m.get("providers") or {}).get(provider) or {}).get("baseUrl"))
if provider and model and base:
    host = urlparse(base).hostname or ""
    if host:
        print(provider + "|" + model + "|" + host)
PY
    )
fi

P_NAME=; P_MODEL=; P_HOST=
if [ -n "$PROVIDER_LINE" ]; then
    P_NAME=${PROVIDER_LINE%%|*}
    REST=${PROVIDER_LINE#*|}
    P_MODEL=${REST%%|*}
    P_HOST=${REST#*|}
    say "provider  $P_NAME  model $P_MODEL  host $P_HOST"
else
    say "provider  (not found in ~/.pi/agent; the route will stay a comment)"
fi

KEY_VAR=$(printf %s "$P_NAME" | tr 'a-z' 'A-Z')_API_KEY

profile_toml() {
    awk -v model="$P_NAME/$P_MODEL" -v host="$P_HOST" -v key="$KEY_VAR" '
        /^agent-args = /      { print "agent-args = [\"--model\", \"" model "\"]"; next }
        /^# \[egress.model\]/ { print "[egress.model]"; next }
        /^# destinations = /  { print "destinations = [\"" host "\"]"; next }
        /^# secret.ref   = /  { print "secret.ref   = \"env://" key "\""; next }
        /^# secret.env   = /  { print "secret.env   = \"" key "\""; next }
        { print }
    ' "$SRC/profile.toml"
}

if [ "$MODE" = print ]; then
    say ""
    say "--- would write $DEST/profile.toml ---"
    if [ -n "$P_HOST" ]; then profile_toml; else cat "$SRC/profile.toml"; fi
    say ""
    say "--- would copy $DEST/policy.dw ---"
    cat "$SRC/policy.dw"
    exit 0
fi

mkdir -p "$DEST"
if [ -n "$P_HOST" ]; then
    profile_toml > "$DEST/profile.toml"
else
    cp "$SRC/profile.toml" "$DEST/profile.toml"
fi
cp "$SRC/policy.dw" "$DEST/policy.dw"
say "installed $DEST"

cd "$REPO"
if box profile show "$NAME" >/tmp/try-box-show.txt 2>&1; then
    say "validated  box profile show $NAME"
else
    say ""
    say "box REFUSED the profile:"
    sed 's/^/  /' /tmp/try-box-show.txt
    die "fix the message above, then run this again"
fi

say ""
say "Pi Central will use it when:"
say "  PI_CENTRAL_BOX_PROFILE=$NAME"

if [ "$MODE" = run ]; then
    say ""
    if [ -z "$P_HOST" ]; then
        die "no provider route was written, so the box reaches no model. Add [egress.model] by hand."
    fi
    eval "KEY_VALUE=\${$KEY_VAR:-}"
    if [ -z "$KEY_VALUE" ]; then
        say "warning: \$$KEY_VAR is empty, so the box starts and fails to authenticate."
        say "         export $KEY_VAR=<your key>, or use the keychain plugin in"
        say "         examples/box-secret-source/ so the key never enters the environment."
        say ""
    fi
    say "box run $NAME"
    exec box run "$NAME"
fi
