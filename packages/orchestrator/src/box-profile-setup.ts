import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { BoxProfileFacts, BoxProfileOperation, BoxProfileOutcome } from "@pi-central/protocol";
import { boxProfilesDir, generateProfile, previewProfile, profileFileFor } from "./box-profile-generate.ts";
import { boxCheckDirFor, type Config, type SandboxInstallation } from "./config.ts";
import { validateNamedBoxProfile } from "./named-box.ts";
import { revealInFileManager } from "./os-actions.ts";

type BoxInstallation = Extract<SandboxInstallation, { kind: "box" }>;
type Ticket = { id: string; fingerprint: string; cwd: string; expires: number; include?: readonly string[] };
const REVIEW_MS = 15 * 60_000;

/** The only profile these operations can touch is the one the operator configured at startup. */
export class BoxProfileSetup {
  #config: Config;
  #box: BoxInstallation;
  #profilesDir: string;
  #path: string;
  #tickets = new WeakMap<object, Ticket>();

  constructor(config: Config, box: BoxInstallation, boxHome = box.boxHome ?? process.env.BOX_HOME) {
    this.#config = config;
    this.#box = box;
    this.#profilesDir = boxHome === undefined ? boxProfilesDir(config.home) : resolve(boxHome, "profiles");
    this.#path = profileFileFor(box.profile, this.#profilesDir);
  }

  facts(): BoxProfileFacts {
    const base = { name: this.#box.profile, path: this.#path };
    try {
      lstatSync(this.#path);
      return { ...base, state: "present", canReveal: process.platform === "darwin" };
    } catch (error) {
      const cause = error as NodeJS.ErrnoException;
      if (cause.code === "ENOENT") return { ...base, state: "missing", canReveal: false };
      return { ...base, state: "unavailable", canReveal: false, message: cause.message };
    }
  }

  async operate(client: object, operation: BoxProfileOperation, onRevealError: (message: string) => void): Promise<BoxProfileOutcome> {
    try {
      const input = {
        name: this.#box.profile,
        home: this.#config.home,
        agentDir: this.#config.providerAgentDir,
        stateDir: this.#config.stateRoot,
        profilesDir: this.#profilesDir,
      };
      switch (operation.action) {
        case "preview": {
          this.#tickets.delete(client);
          this.#require("missing");
          const cwd = this.#project(operation.cwd);
          /*
           * The provider choice is part of the approved fingerprint, because it changes `models.json`, `auth.json`
           * and the `[egress]` tables together. Re-previewing with a different selection therefore produces a
           * different fingerprint, which is what makes "the preview changed, review it again" true rather than
           * decorative.
           */
          const include = operation.providers;
          const { preview, fingerprint } = previewProfile({ ...input, ...(include === undefined ? {} : { include }) });
          const ticket = randomUUID();
          /*
           * The SELECTION is part of the ticket, not just of the preview.
           *
           * The fingerprint is computed over the rendered files, and the selection changes them, so a create that
           * re-planned without the selection would produce a different fingerprint and answer "The profile preview
           * has changed" for a reader who only unticked a provider. Measured exactly that way.
           */
          this.#tickets.set(client, { id: ticket, fingerprint, cwd, expires: Date.now() + REVIEW_MS, ...(include === undefined ? {} : { include }) });
          return { status: "preview", ticket, cwd, preview: { ...preview, cwd } };
        }
        case "create": {
          const ticket = this.#tickets.get(client);
          if (ticket === undefined || ticket.id !== operation.ticket || Date.now() > ticket.expires) {
            throw new Error("Preview this profile again before creating it.");
          }
          this.#tickets.delete(client);
          this.#require("missing");
          if (this.#project(ticket.cwd) !== ticket.cwd) throw new Error("The project folder changed. Preview the profile again.");
          generateProfile({ ...input, ...(ticket.include === undefined ? {} : { include: ticket.include }) }, ticket.fingerprint);
          return { status: "validated", cwd: ticket.cwd, created: true, validation: await validateNamedBoxProfile(this.#box, ticket.cwd) };
        }
        case "validate": {
          this.#require("present");
          const cwd = this.#project(operation.cwd);
          return { status: "validated", cwd, created: false, validation: await validateNamedBoxProfile(this.#box, cwd) };
        }
        case "reveal": {
          this.#require("present");
          const result = revealInFileManager(this.#profilesDir, join(this.#box.profile, "profile.toml"), {
            onLaunchError: (error) => onRevealError(error.message),
          });
          return result.ok ? { status: "revealed" } : { status: "error", message: result.error.message };
        }
        default:
          throw new Error("Unknown Box profile action.");
      }
    } catch (error) {
      return { status: "error", message: (error as Error).message };
    }
  }

  #require(state: "missing" | "present"): void {
    const facts = this.facts();
    if (facts.state === state) return;
    if (facts.state === "unavailable") throw new Error(facts.message ?? "The profile could not be checked.");
    if (facts.state === "present") throw new Error("The profile already exists. Pi Central will not replace it.");
    throw new Error("The profile is missing. Preview it to create a starting profile.");
  }

  /**
   * The folder a check runs in.
   *
   * Box resolves a profile FOR a directory and reports what a run there would get — `box profile show` has no
   * directory-independent answer — so a check needs one even when the reader has not chosen where to work.
   * Absent or empty therefore means Pi Central's own state folder: never the home folder, which Box refuses
   * outright, and never a copy of anything the operator owns.
   */
  #project(value: unknown): string {
    if (value === undefined || value === "") return this.#checkDir();
    if (typeof value !== "string" || value.includes("\0")) throw new Error("Enter a project folder for Box to check.");
    const typed = value.trim();
    const path = typed.startsWith("~/") ? join(this.#config.home, typed.slice(2)) : typed;
    if (!isAbsolute(path)) throw new Error("Enter the full path of a project folder, or a path starting with ~/.");
    try {
      const cwd = realpathSync(path);
      if (statSync(cwd).isDirectory()) return cwd;
    } catch { /* a missing or unreadable folder has the same remedy */ }
    throw new Error(`Box cannot check ${path}. Choose an existing, readable project folder.`);
  }

  #checkDir(): string {
    const dir = boxCheckDirFor(this.#config);
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  }
}
