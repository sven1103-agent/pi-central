import type { BackendCapabilities } from "./sandbox-backend.ts";

/**
 * What this backend states about itself.
 *
 * Read against the box's documentation and the spike's measurements, not against a wish. The entry that
 * reads worst is the one that matters most: socketForbid "refused" is a capability LOST relative to
 * Safehouse, and saying so is the whole point of the field.
 */
export const BOX_CAPABILITIES: BackendCapabilities = {
  name: "Strands Box (mount view + seccomp, filesystem lists + Dogwood policy)",
  policyCovers: {
    // "view" means the [filesystem] lists, which is the kernel surface and the one the agent's own file
    // tools obey. This dialect has no separate metadata action.
    read: "view",
    write: "view",
    metadata: "nothing",
  },
  // The property Increment 9 must not lose: a deny in the filesystem list is kept by every process in
  // the box — measured, one entry generated the rules AND appeared in the agent's and every tool's deny
  // list.
  bindsProcesses: "agent-and-its-file-tools",
  // Required by the interface. A Dogwood forbid outranks a permit regardless of order, which is the
  // property fragment.ts's restated specificity exists only because SBPL lacks.
  conflictResolution: "forbid-over-permit",
  // Measured: an unrecognised action refuses to load, naming it (check-translation.sh check 2).
  unsupportedDeny: "refused-at-configuration",
  // Provenance, and this time the view really is the control: a program written outside every grant was
  // refused, while one written into a grant ran.
  executeConfinement: "filesystem-provenance",
  mayExecuteBeyondItsView: false,
  // THE NARROWING. net:connect has no socket field, so a unix-socket deny has no counterpart.
  socketForbid: "refused",
  // Box permits the agent's own server to listen on the ports a profile names, and nothing in the box can
  // bind any other. Quoted from Box 0.4.1, docs/cli/limitations.md, "Servers in the box".
  mayListen: "agent-only",
  serversInSession:
    "A program in a box cannot listen on a network port, even on 127.0.0.1, and Box records no denial for " +
    "the refused port — the only symptom is the program's own Operation not permitted. The one exception is " +
    "the agent's own server: ports a profile declares with [[agent.ingress]] may be bound inside the box, " +
    "and each relay port on the host reaches it. Without such a row, run a dev server outside the box.",
  // NOT established by the spike: the socket arm reported REFUSED, but whether the errno is EPERM
  // (denied) or ENOENT (invisible) was left open in ADR-0020. A view that never exposes the path
  // suggests invisible, and this says so rather than claiming what was not measured.
  missingPathReads: "invisible",
  // A project-supplied policy would be a widening channel, so this backend does not offer the surface
  // at all. The admission test refuses anything but "ignored".
  projectConfiguration: "ignored",
  statements: [
    "A deny is only effective where the mount view applies it: the [filesystem] list, not the policy. A " +
      "rule in the policy engine binds the box's shell and its Python, and nothing else in the session.",
    "Entries are exact paths. A system directory is refused as a grant or a deny — measured: /usr/bin is " +
      "refused because a system root is never a grantable tree. A pattern is refused too, which is why " +
      "~/.ssh is denied as a directory rather than as a key-name list.",
    "A denied path must exist when the box launches. An entry for an absent path cannot be lowered, so it " +
      "is written optional and the deny does NOT hold until the path exists.",
    "There is no unix-socket deny: net:connect carries a host, not a socket path, and naming a socket " +
      "attribute refuses to load. A session therefore reaches any socket its view exposes, including an " +
      "ssh-agent socket if one is granted — a capability today's backend has and this one does not.",
    "Execution is confined by the view rather than by a list: a program written outside every grant was " +
      "refused, and one written into a grant ran. A list would fail closed on an interpreter nobody " +
      "predicted; a view cannot be enumerated wrong, but it cannot grant a system tree either.",
  ],
};
