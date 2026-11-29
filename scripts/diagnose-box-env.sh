#!/bin/sh
# Diagnose ONE question: does a route's secret.env reach the agent's environment?
#
# The 'agent' is /usr/bin/env, so a run prints the environment Box gives a workload. No pi, no
# node, no models.json, no keychain reader - if the variable is absent here, the profile is not
# the reason and no amount of profile editing will fix it.
#
#   sh scripts/diagnose-box-env.sh
set -eu
REPO=$(cd "$(dirname "$0")/.." && pwd)
DN="$HOME/.strands/box/profiles/pi-central-diag"
mkdir -p "$DN"
cat > "$DN/profile.toml" <<TOML
# The agent IS env, so the run prints what Box installs. Everything else is minimal on purpose.
packs    = ["@box/git"]
plugins  = ["keychain"]
policies = ["policy.dw"]

[profile]
name = "pi-central-diag"

[project]
access = "write"

[agent]
command = ["/usr/bin/env"]

# Named the way @box/openai names its own: egress.<provider>, secret.env = the provider's usual
# variable. That is the shape a real provider pack uses, so the answer applies to one.
[egress.opencode-go]
destinations = ["opencode.ai"]
secret.ref   = "keychain://opencode-go-private"
secret.env   = "OPENCODE_GO_PRIVATE_API_KEY"
TOML
cp "$HOME/.strands/box/profiles/pi-central-example/policy.dw" "$DN/" 2>/dev/null || cat > "$DN/policy.dw" <<DW
@id("shell_commands")
permit (principal, action == Box::Action::"shell:exec", resource);

@id("dev_null")
permit (principal, action in [Box::Action::"fs:read", Box::Action::"fs:write"], resource)
when { context.input.path == "/dev/null" };
DW

cd "$REPO"
echo "validating..."
box profile show pi-central-diag >/dev/null 2>&1 || { box profile show pi-central-diag 2>&1 | tail -5; exit 1; }
echo "running the env probe..."
echo
box run pi-central-diag 2>&1 | grep -E "^OPENCODE_GO_PRIVATE_API_KEY=|^BOX_|^PI_" | sed "s/=.*/=<value hidden, present>/" | head -12
echo
echo "If OPENCODE_GO_PRIVATE_API_KEY is absent above, a route secret never enters the agent environment."
