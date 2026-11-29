# A secret source for Strands Box

A **secret source** is a small program Box runs on your machine, outside the box, to read one
secret when it starts. The agent never sees the program or the real value — it gets a placeholder,
and Box puts the secret on each request the profile allows.

This folder shows you the shape of one, and gives you a working reader for the macOS keychain.
It is an example, not a shipped feature: nothing here is installed until you install it.

| File | What it is |
| --- | --- |
| `plugin.toml` | A commented skeleton: every key a plugin can hold, explained in place |
| `keychain/plugin.toml` | A working plugin: scheme `keychain`, reads a keychain item |
| `keychain/keychain-secret` | Its reader — the program that does the lookup |

Official documentation, which is authoritative and beats this file:

- <https://github.com/strands-agents/box/blob/main/docs/cli/plugins.md>
- <https://github.com/strands-agents/box/blob/main/docs/cli/plugins-reference.md>

---

## Before anything else: a plugin is not a pack

> Every program a pack names runs **inside** the box. A plugin names a program that runs **on your
> machine**, outside the box, with your own sign-in. So a plugin follows stricter rules than a pack,
> and **only your profile can list one.**

That is why a plugin lives in `~/.strands/box/plugins/<name>/` and is listed in a profile you own.

---

## The two route shapes

```toml
# Your own route: a destination you are ADDING.
[egress.github]
destinations = ["api.github.com"]
secret.ref = "op://Personal/GitHub/token"
secret.env = "GH_TOKEN"

# A pack's route: the pack already declared the destination, and you are only saying where
# the secret comes from. Note the NESTED table.
[egress.anthropic.secret]
ref = "op://Private/Anthropic/credential"
env = "ANTHROPIC_API_KEY"
```

Writing the second as the first is the mistake to avoid: a bare `[egress.anthropic]` holding only a
`secret.ref` **replaces** the pack's destinations rather than adding to it, and the session then
reaches no host at all.

`secret.env` versus `secret.header`: `env` puts a *placeholder* in the session's environment under
that name, which is what a program reading a variable needs. `header` puts it on the outgoing request,
which is what an API calling with `x-api-key` needs. Neither puts the real value in the box.

---

## Two ways to get a secret in

### A. `env://` — a plain environment variable

The value lives in your shell; Box reads it on the host. No plugin needed.

```toml
[egress.anthropic]
destinations = ["api.anthropic.com"]
secret.ref = "env://ANTHROPIC_API_KEY"
secret.header = "x-api-key"
```

```console
$ box profile show .box/profile.toml
box: Profile .box/profile.toml
✓ Resolves for this directory
```

### B. A plugin — for anything that is not a plain variable

A vault, a password manager, a signing daemon, or a program you wrote. Box ships two you may not
need to replace:

| Plugin | scheme | reads |
| --- | --- | --- |
| `@box/1password` | `op` | `op read op://Vault/Item/field` |
| `@box/aws-secrets-manager` | `aws` | an AWS Secrets Manager secret |

Anything else: copy `plugin.toml` from this folder and edit it.

---

## The keychain plugin

The macOS keychain needs a program to read it, so it needs a plugin:

```text
keychain/
  plugin.toml        the plugin, scheme "keychain"
  keychain-secret    the reader
```

### Install

```sh
mkdir -p ~/.strands/box/plugins/keychain
cp keychain/plugin.toml keychain/keychain-secret ~/.strands/box/plugins/keychain/
chmod +x ~/.strands/box/plugins/keychain/keychain-secret
```

Then edit **one line** in the copied `plugin.toml`: the `program` input, to that absolute path.

### Use, in a profile you own

```toml
plugins = ["keychain"]              # top-level key, ABOVE every [table]

[egress.anthropic.secret]           # a pack owns this route; override just its secret
ref = "keychain://my-api-key"       # service-only lookup
env = "ANTHROPIC_API_KEY"
```

`plugins` is a **top-level** key. Written after any `[table]` header, TOML sinks it into that table
and Box reports it as an unknown key.

### The reference syntax

```text
keychain://<service>              -> security find-generic-password -ws <service>
keychain://<service>/<account>    -> security find-generic-password -s <service> -a <account> -w
```

The account form **narrows the match**; it is not a stricter spelling of the same lookup. Two items
with the same service and different accounts are two different secrets.

### Verify it resolves, without printing the secret

```sh
~/.strands/box/plugins/keychain/keychain-secret my-api-key | wc -c   # a byte count, not the key
box profile show <name> --full | sed -n '/plugins/,+2p'
```

Printing the value to a terminal or a transcript puts a live key in scrollback. `wc -c` answers
*"did it resolve"* without answering *"what is it"*.

---

## Which keychain holds my item?

macOS keeps up to three keychains and `security` consults a **search list**. Which one answers
decides what you must grant — and whether the item is found at all. Two commands answer it:

```sh
security list-keychains        # what is searched, in order
security default-keychain      # which one is the default

security find-generic-password -s my-api-key   # metadata only: which keychain holds it
```

The shape of the output, with invented names:

```console
$ security list-keychains
    "/Users/me/Library/Keychains/login.keychain-db"     <- the user login keychain
    "/Users/me/.pi/agent/agent.keychain-db"             <- a keychain of your own
    "/Library/Keychains/System.keychain"                <- the System keychain

$ security find-generic-password -s my-api-key
keychain: "/Users/me/.pi/agent/agent.keychain-db"
    "acct"<blob>="me"
    "svce"<blob>="my-api-key"
```

An item can live in a keychain that is neither the login keychain nor the default one, and resolve
only because that file is on the search list. Read `login.keychain-db` directly and the same item
gives exit 44 — *"could not be found"*.

### The reader names a file, so the search list is never consulted

| what | what it reads | what you must grant |
| --- | --- | --- |
| `PI_CENTRAL_KEYCHAIN` unset | `~/.agent/agent.keychain-db` — **the default** | that keychain file |
| `PI_CENTRAL_KEYCHAIN` set | that file only | that keychain file |

The default is a file on purpose. An earlier version left it unset, which means the **search list**
— and the search list starts with `login.keychain-db`. Two things follow, both bad:

- **macOS asks for your login keychain** on a lookup that only wants an item from the agent
  keychain. That dialog is the whole cost of the unset default.
- Under a sandbox with no `~/Library/Preferences/com.apple.security.plist` grant, `security`
  falls back to `[login, System]`, never sees the agent keychain, and every lookup fails — with no
  error that says so.

Reading the login keychain is never what this reader is for: it exists so provider keys live in a
keychain of their own. Name that file and the run asks for nothing.

```sh
export PI_CENTRAL_KEYCHAIN=$HOME/.other/keychain-db   # only to point somewhere else
```

The plugin passes `PI_CENTRAL_KEYCHAIN` through, so the variable overrides the default without
editing anything.

### A keychain file is a positional argument, never a flag

```console
$ security find-generic-password -ws my-api-key -k ~/.pi/agent/agent.keychain-db
find-generic-password: illegal option -- k

$ security find-generic-password -ws my-api-key ~/.pi/agent/agent.keychain-db   # correct
```

### Creating a keychain of your own

Useful if you want provider keys out of the login keychain, where every other app can read them.

```sh
security create-keychain -p "$KEYCHAIN_PASSWORD" $HOME/.pi/agent/agent.keychain-db
security set-keychain-settings $HOME/.pi/agent/agent.keychain-db   # no auto-lock timeout
security list-keychains -d user -s $(security list-keychains -d user | tr -d '"') $HOME/.pi/agent/agent.keychain-db

security add-generic-password -s my-api-key -a "$(whoami)" -w $HOME/.pi/agent/agent.keychain-db
```

Three things to know before you do it:

- **It locks on reboot.** A keychain has its own lock state, and `security` prompts when a lookup
  meets a locked one. With this plugin the prompt appears once, at Box start, rather than once per
  session.
- **The search list is optional.** If every reference names the file explicitly, it need not be on
  the list — and then no plist grant is needed either.
- **It is yours to back up.** Losing the file loses the keys; there is no recovery. That is the
  trade for keeping them out of the login keychain.

---

## The three rules the reader follows

Each one was learned by breaking it, which is why each has a test that fails when it is broken:

1. **stdout is the secret and nothing else.** A stray `echo` becomes part of the key, and the
   failure surfaces as an authentication error at the API rather than as a wrong plugin. Every
   message in the reader goes to stderr for that reason.
2. **Exit non-zero with a reason on stderr** when it cannot read. Box stops the run and shows that
   message, so the failure reaches you *before* the agent does.
3. **Never put the secret in argv.** `ps` shows a process's arguments to the same user. The reader
   passes the *reference* to `security`, never the value, and pipes the result.

---

## Building your own

`plugin.toml` in this folder is a skeleton with every key explained. Copy it to
`~/.strands/box/plugins/<name>/`, set `name` to the folder name, set `scheme` to the prefix your
`secret.ref` will use, and point `program` at your reader.

Use `keychain/keychain-secret` as the shape of a reader: it is short, it handles the four failure
paths separately, and it never lets the value near an argument.