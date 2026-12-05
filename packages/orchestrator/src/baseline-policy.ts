/**
 * The deny set a session starts with, as CODE rather than as a file this project ships.
 *
 * Why it is not a profile: not one rule here is governance. An agent must not read the user
 * SSH private keys is not a preference, any more than the renderer must not read the keychain
 * is. A user who omitted the renderer five would not be expressing a policy opinion - they
 * would be shipping a hole. So the mechanism ships, and what a user decides (which hosts,
 * which model, how much of the project) is theirs to add.
 *
 * The `consumers` field is what lets one baseline serve both sandboxed processes. It is a fact
 * about the consumer, not a preference of the person reading it: the sidecar resolves no
 * provider key (ADR-0018), so the credential denies that bind only it are listed as such.
 *
 * Every rule carries a `why`, and validateProfile refuses one without it. A rule whose reason
 * cannot be written down is a rule nobody can review.
 */
import type { PolicyProfile } from "./policy-profile.ts";

export const BASELINE_POLICY = {
  name: "pi-central-baseline",
  version: 1,
  description:
    "The confinement mechanism: host identity credentials closed, and the agent still reaches what it " +
    "legitimately owns. No route, so no host is reachable until a profile adds one.",
  notes: [
    "This is DATA in code, not a file an installation edits. Narrowing it is an overlay. Widening it " +
      "is an explicit, recorded act that wideningReason() must accept.",
    "Every path is derivable (home, workspace) or true on any POSIX machine. No package-manager " +
      "prefix, because that is one machine's furniture.",
    "A rule states which consumers it binds. Absent means both, because forgetting must close a path " +
      "for everyone rather than for the process the author had in mind.",
    "A profile carries governance - routes, model, project access. This carries the mechanism those " +
      "choices sit inside.",
  ],
  deny: [
    {
      "id": "host-gitconfig",
      "path": "/.gitconfig",
      "kind": "home-prefix",
      "operations": [
        "read"
      ],
      "why": "The host's global gitconfig may set credential.helper to a route that resolves a token from the login keychain, which no file deny on ~/.ssh would stop."
    },
    {
      "id": "host-git-config-dir",
      "path": "/.config/git",
      "kind": "home-subpath",
      "operations": [
        "read"
      ],
      "why": "Same route, one directory down. The agent uses its own GIT_CONFIG_GLOBAL."
    },
    {
      "id": "host-gitattributes",
      "path": "/.gitattributes",
      "kind": "home-literal",
      "operations": [
        "read"
      ],
      "why": "A global attributes file can name a filter driver, which is a program the host would run on the agent's behalf."
    },
    {
      "id": "host-gh-read",
      "path": "/.config/gh",
      "kind": "home-subpath",
      "operations": [
        "read"
      ],
      "why": "The host's GitHub CLI config. The agent uses its own GH_CONFIG_DIR."
    },
    {
      "id": "host-gh-write",
      "path": "/.config/gh",
      "kind": "home-subpath",
      "operations": [
        "write"
      ],
      "why": "A write grant here was a config-tampering surface: the agent could change the host's gh identity."
    },
    {
      "id": "user-ssh",
      "path": "/.ssh",
      "kind": "home-subpath",
      "operations": [
        "read",
        "write",
        "metadata"
      ],
      "why": "The user's whole SSH world, denied as a DIRECTORY. A list of key names fails open on the next key nobody predicted \u2014 measured, it left cupserver and a strongbox key readable while reporting three others refused."
    },
    {
      "id": "login-keychains",
      "path": "/Library/Keychains",
      "kind": "home-subpath",
      "operations": [
        "read",
        "write"
      ],
      "why": "The user's login keychain. Provider-key resolution grants only the AGENT's keychain, and least privilege is the control because the keychain is all-or-nothing over IPC."
    },
    {
      "id": "system-keychains",
      "path": "/Library/Keychains",
      "kind": "subpath",
      "operations": [
        "read",
        "write"
      ],
      "why": "The System keychain, by absolute path."
    },
    {
      "id": "renderer-npmrc",
      "path": "/.npmrc",
      "kind": "home-prefix",
      "operations": [
        "read"
      ],
      "consumers": [
        "sidecar"
      ],
      "why": "A prefix, not a literal: ~/.npmrc.local and friends are read the same way by npm, and the file commonly holds //registry.example/:_authToken. A renderer never runs npm, so closing it costs nothing here. It stays readable for a SESSION, which may install from a private registry; closing it there needs an agent npm token, an ADR-0010 decision and not a drive-by edit."
    },
    {
      "id": "renderer-gh-cache",
      "path": "/.cache/gh",
      "kind": "home-subpath",
      "operations": [
        "read"
      ],
      "consumers": [
        "sidecar"
      ],
      "why": "The base profile grants this, so a renderer could read the gh token it caches. Found by a coverage assertion that asked does any rule deny this path rather than is this rule present."
    },
    {
      "id": "renderer-gh-data",
      "path": "/.local/share/gh",
      "kind": "home-subpath",
      "operations": [
        "read"
      ],
      "consumers": [
        "sidecar"
      ],
      "why": "Same cache, the other location gh uses on Linux."
    },
    {
      "id": "renderer-gh-state",
      "path": "/.local/state/gh",
      "kind": "home-subpath",
      "operations": [
        "read"
      ],
      "consumers": [
        "sidecar"
      ],
      "why": "Same cache, the state directory."
    },
    {
      "id": "renderer-mach-unspecified",
      "path": "/Library/Keychains",
      "kind": "subpath",
      "operations": [
        "read",
        "write"
      ],
      "consumers": [
        "sidecar"
      ],
      "why": "The System keychain by absolute path, denied again for the renderer. It is already denied through the home-subpath entry above for a session; stating it per-consumer keeps the renderer list complete on its own terms rather than inferred from another rule."
    },
    {
      "id": "user-ssh-restated",
      "path": "/.ssh",
      "kind": "home-literal",
      "operations": [
        "read",
        "write",
        "metadata"
      ],
      "why": "Deliberately DUPLICATED, not tidiness. SBPL resolves a conflict by last-matching rule, and the base profile emits (home-literal \"/.ssh/config\") \u2014 a literal, strictly more specific than the directory subpath \u2014 so the base's own paths are named again at their own specificity and the deny wins under either reading. Modelled as a deny and never as an allow: it grants nothing."
    },
    {
      "id": "user-ssh-config",
      "path": "/.ssh/config",
      "kind": "home-literal",
      "operations": [
        "read",
        "write",
        "metadata"
      ],
      "why": "The base profile names this path as a literal, which is stricter than the directory subpath. Restating the deny at the same specificity is what makes it authoritative whichever rule the engine reads last."
    },
    {
      "id": "user-ssh-known_hosts",
      "path": "/.ssh/known_hosts",
      "kind": "home-literal",
      "operations": [
        "read",
        "write",
        "metadata"
      ],
      "why": "The base profile names this path as a literal, which is stricter than the directory subpath. Restating the deny at the same specificity is what makes it authoritative whichever rule the engine reads last."
    },
    {
      "id": "user-ssh-known_hosts-old",
      "path": "/.ssh/known_hosts.old",
      "kind": "home-literal",
      "operations": [
        "read",
        "write",
        "metadata"
      ],
      "why": "The base profile names this path as a literal, which is stricter than the directory subpath. Restating the deny at the same specificity is what makes it authoritative whichever rule the engine reads last."
    },
    {
      "id": "user-ssh-allowed_signers",
      "path": "/.ssh/allowed_signers",
      "kind": "home-literal",
      "operations": [
        "read",
        "write",
        "metadata"
      ],
      "why": "The base profile names this path as a literal, which is stricter than the directory subpath. Restating the deny at the same specificity is what makes it authoritative whichever rule the engine reads last."
    },
    {
      "id": "user-ssh-config-dir",
      "path": "/.ssh/config.d",
      "kind": "home-subpath",
      "operations": [
        "read",
        "write",
        "metadata"
      ],
      "why": "IncludedFiles can pull in a whole directory of host configs, each of which can name a signing key path. Denied as a directory for the same reason as ~/.ssh itself."
    }
  ],
  allow: [
    {
      "id": "agent-own-root",
      "path": "{{agentRoot}}",
      "kind": "subpath",
      "operations": [
        "read",
        "write"
      ],
      "why": "The agent's own credential tree READ-WRITE. The denies above only help if the agent can still reach what it legitimately owns; without this the session is configured to read files it may not open."
    }
  ],
  raw: [
    {
      "id": "ssh-agent-sockets",
      "consumers": [
        "session"
      ],
      "why": "The ssh-agent's listeners, denied at the NETWORK layer because a file deny does not cover connect() on a unix socket. A session with agent access could sign as the user with any loaded key WITHOUT reading a key file. Defence in depth: the spawn environment is sanitized too (C11), and both layers are applied because either alone is a single point of failure. No counterpart exists in a backend whose policy has no socket action, which is issue #310's stated loss.",
      "rules": [
        "(deny network-outbound",
        "    (remote unix-socket (path-regex #\"^/private/tmp/com\\.apple\\.launchd\\.[^/]+/Listeners$\"))",
        "    (remote unix-socket (path-regex #\"^/tmp/com\\.apple\\.launchd\\.[^/]+/Listeners$\"))",
        "    (remote unix-socket (path-regex #\"^/private/var/run/com\\.apple\\.launchd\\.[^/]+/Listeners$\"))",
        "    (remote unix-socket (path-regex #\"^/var/run/com\\.apple\\.launchd\\.[^/]+/Listeners$\"))",
        "    (remote unix-socket (path-regex (string-append \"^\" HOME_DIR \"/\\\\.ssh/agent(/.*)?$\")))",
        ")"
      ]
    }
  ],
} satisfies PolicyProfile;
