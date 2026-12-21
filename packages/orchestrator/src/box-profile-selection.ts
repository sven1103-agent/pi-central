import { readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { BoxProfileOperation, BoxProfileOutcome, SandboxChoice, SandboxSelectionFacts } from "@pi-central/protocol";
import { boxProfilesDir } from "./box-profile-generate.ts";
import { DEFAULT_BOX_PROFILE } from "./config.ts";
import { BoxProfileSetup } from "./box-profile-setup.ts";
import type { Config, SandboxSelectionConfig } from "./config.ts";
import { isNamedBoxProfile, sameSandboxChoice, saveSandboxChoice } from "./sandbox-choice.ts";

type SelectionOperation = Extract<BoxProfileOperation, { action: "previewSelection" | "createSelection" | "useExisting" | "locateProfile" | "useProfilePath" | "keepSafehouse" }>;

export function isSelectionOperation(operation: BoxProfileOperation | undefined): operation is SelectionOperation {
  return operation?.action === "previewSelection" || operation?.action === "createSelection" ||
    operation?.action === "useExisting" || operation?.action === "locateProfile" ||
    operation?.action === "useProfilePath" || operation?.action === "keepSafehouse";
}

/** Validate and record a choice for the next launch without mutating the running supervisor's configuration. */
export class BoxProfileSelection {
  #config: Config;
  #selection: SandboxSelectionConfig;
  #active: SandboxChoice;
  #saved: SandboxChoice | undefined;
  #starter: BoxProfileSetup | undefined;
  #boxHome: string | undefined;
  #profilesDir: string;
  /**
   * The name the previewed starter will be written to.
   *
   * Carried from the preview to the create because `create` takes only a ticket: the ticket identifies a
   * fingerprint over the rendered document, and the NAME is part of what was reviewed, so re-deriving it later
   * could create a profile the reader never saw.
   */
  #starterName: string | undefined;
  /** Setups by profile name, so a previewed starter keeps the ticket its create needs. */
  #starters = new Map<string, BoxProfileSetup>();

  constructor(config: Config, selection: SandboxSelectionConfig, boxHome = selection.box?.boxHome ?? process.env.BOX_HOME) {
    this.#config = config;
    this.#selection = selection;
    this.#active = config.sandbox.kind === "box" ? {
      kind: "box", profile: config.sandbox.profile,
      ...(config.sandbox.boxHome === undefined ? {} : { boxHome: config.sandbox.boxHome }),
    } : { kind: "safehouse" };
    this.#saved = selection.saved;
    this.#boxHome = boxHome;
    this.#profilesDir = profilesDirFor(config.home, boxHome);
    if (selection.box !== undefined) this.#starter = new BoxProfileSetup(config, selection.box, boxHome);
  }

  requiresChoice(): boolean {
    return this.#selection.required && this.#saved?.kind !== "safehouse";
  }

  #restartRequired(): boolean {
    if (this.#selection.source === "environment" || this.#saved === undefined) return false;
    const saved = this.#saved.kind === "box" && this.#saved.boxHome === undefined && process.env.BOX_HOME !== undefined
      ? { ...this.#saved, boxHome: resolve(process.env.BOX_HOME) }
      : this.#saved;
    return !sameSandboxChoice(this.#active, saved);
  }

  facts(): SandboxSelectionFacts {
    const result: SandboxSelectionFacts = {
      source: this.#selection.source,
      active: this.#active,
      ...(this.#saved === undefined ? {} : { saved: this.#saved }),
      required: this.requiresChoice(),
      restartRequired: this.#restartRequired(),
      canKeepSafehouse: this.#selection.canKeepSafehouse,
    };
    const box = this.#selection.box;
    if (box === undefined || this.#starter === undefined) return result;
    const dir = this.#profilesDir;
    const canCreateStarter = this.#active.kind === "safehouse" && this.#saved?.kind !== "box";
    try {
      const present = readdirSync(dir).filter(isNamedBoxProfile).sort();
      const profiles = present.flatMap((profile) => {
        const facts = new BoxProfileSetup(this.#config, { ...box, profile }, this.#boxHome).facts();
        return facts.state === "present" ? [facts] : [];
      });
      /*
       * Generation is offered whenever the reader has not already left Safehouse for Box — and written under a
       * name that is FREE, so an existing profile is never in the way and never touched.
       *
       * The gate used to be `starter.state === "missing"`, i.e. "the one hardcoded name does not exist yet", which
       * hid the capability from the reader who most plausibly wants it: someone whose own `pi-central` profile is
       * hand-written, half-finished, or broken. They were shown only "use the profile you already have", which is
       * the answer they had come to replace. Measured on a real run with a real Box home.
       */
      const starterName = canCreateStarter ? freeProfileName(DEFAULT_BOX_PROFILE, present) : undefined;
      /*
       * The starter's facts describe the file that would actually be WRITTEN, so they follow the free name. A
       * review that named `pi-central` while creating `pi-central-2` would ask the reader to approve one path and
       * write another.
       */
      const starter = starterName === undefined || starterName === box.profile
        ? this.#starter.facts()
        : new BoxProfileSetup(this.#config, { ...box, profile: starterName }, this.#boxHome).facts();
      return { ...result, box: { starter, canCreateStarter, ...(starterName === undefined ? {} : { starterName }), profiles } };
    } catch (error) {
      return { ...result, box: {
        starter: this.#starter.facts(), canCreateStarter, profiles: [],
        ...((error as NodeJS.ErrnoException).code === "ENOENT" ? {} : { message: (error as Error).message }),
      } };
    }
  }

  async operate(client: object, operation: SelectionOperation): Promise<BoxProfileOutcome> {
    try {
      if (this.#selection.source === "environment") throw new Error("An environment override pins this launch. Remove it before changing the saved choice.");
      if (this.#restartRequired()) throw new Error("A different profile is already saved. Restart Pi Central to use it.");
      if (operation.action === "keepSafehouse") {
        if (!this.#selection.canKeepSafehouse) throw new Error("Safehouse is not available on this host.");
        this.#save({ kind: "safehouse" });
        return { status: "savedSelection" };
      }
      const box = this.#selection.box;
      if (box === undefined || this.#starter === undefined) throw new Error("Install Strands Box before choosing a profile.");
      if ((operation.action === "previewSelection" || operation.action === "createSelection") && this.#active.kind === "box") {
        throw new Error("This installation already uses a Box profile. Choose another existing profile instead.");
      }
      if (operation.action === "locateProfile" || operation.action === "useProfilePath") {
        const chosen = locateNamedProfile(operation.path, this.#config.home);
        const setup = new BoxProfileSetup(this.#config, { ...box, ...chosen });
        if (operation.action === "locateProfile") return { status: "located", profile: setup.facts() };
        const result = await setup.operate(client, { action: "validate", ...(operation.cwd === undefined ? {} : { cwd: operation.cwd }) }, () => {});
        if (result.status === "validated" && result.validation.status === "accepted") this.#save(chosen);
        return result;
      }
      let result: BoxProfileOutcome;
      let profile = box.profile;
      if (operation.action === "previewSelection" || operation.action === "createSelection") {
        /*
         * The starter may be asked for under a name of the reader's choosing — `pi-central-2` when `pi-central`
         * already exists — so the setup object is built from the REQUESTED name rather than the configured one.
         * An unrequested name falls back to the configured profile, which keeps every previous sender's meaning.
         */
        const name = operation.action === "previewSelection" ? (operation.name ?? box.profile) : this.#starterName;
        if (name === undefined) throw new Error("Preview the profile again before creating it.");
        if (!isNamedBoxProfile(name)) throw new Error("Choose a name using letters, digits, dots, dashes or underscores.");
        if (name !== box.profile && this.#exists(name)) throw new Error(`A profile named ${name} already exists. Pi Central will not replace it.`);
        /*
         * ONE setup object across preview and create.
         *
         * Its confirmation ticket lives in a `WeakMap` on the instance, so building a second object for the same
         * name loses the ticket and every creation answers "Preview this profile again before creating it" — which
         * is exactly what happened the first time this was written.
         */
        const setup = name === box.profile ? this.#starter : this.#starterFor(name);
        if (operation.action === "previewSelection") {
          this.#starterName = name;
          return await setup.operate(client, {
            action: "preview",
            ...(operation.cwd === undefined ? {} : { cwd: operation.cwd }),
            ...(operation.providers === undefined ? {} : { providers: operation.providers }),
          }, () => {});
        }
        result = await setup.operate(client, { action: "create", ticket: operation.ticket }, () => {});
        profile = name;
      } else {
        if (!isNamedBoxProfile(operation.profile)) throw new Error("Choose an existing named Box profile.");
        profile = operation.profile;
        result = await new BoxProfileSetup(this.#config, { ...box, profile }, this.#boxHome)
          .operate(client, { action: "validate", ...(operation.cwd === undefined ? {} : { cwd: operation.cwd }) }, () => {});
      }
      if (result.status === "validated" && result.validation.status === "accepted") {
        this.#save({ kind: "box", profile, ...(box.boxHome === undefined ? {} : { boxHome: box.boxHome }) });
      }
      return result;
    } catch (error) {
      return { status: "error", message: (error as Error).message };
    }
  }

  #starterFor(name: string): BoxProfileSetup {
    const existing = this.#starters.get(name);
    if (existing !== undefined) return existing;
    const box = this.#selection.box;
    if (box === undefined) throw new Error("Install Strands Box before choosing a profile.");
    const created = new BoxProfileSetup(this.#config, { ...box, profile: name }, this.#boxHome);
    this.#starters.set(name, created);
    return created;
  }

  /** Box identifies a profile by where it lives, so half a directory is still a collision. */
  #exists(name: string): boolean {
    try {
      statSync(join(this.#profilesDir, name));
      return true;
    } catch {
      return false;
    }
  }

  #save(choice: SandboxChoice): void {
    saveSandboxChoice(this.#config.stateRoot, choice);
    this.#saved = choice;
  }
}

/** Where the profiles of the configured Box home live, or this machine's own. */
function profilesDirFor(home: string, boxHome: string | undefined): string {
  return boxHome === undefined ? boxProfilesDir(home) : resolve(boxHome, "profiles");
}

/**
 * The first free name a generated profile can take, so an existing one is never overwritten.
 *
 * `pi-central`, then `pi-central-2`, `pi-central-3`, … A SUFFIX rather than asking the reader to type a name:
 * naming a profile is not a decision they have information for, and `[profile] name` is bound to its directory
 * (measured), so the name and the folder have to agree — one thing to get right, not two.
 *
 * A name is free when NEITHER its directory exists nor its `profile.toml`, because Box identifies a profile by
 * where it lives and half a directory is still a collision.
 */
export function freeProfileName(base: string, taken: readonly string[]): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error(`Every name from ${base} to ${base}-99 is taken. Use an existing profile.`);
}

/** A location links the whole named profile and Box home; a loose file does not carry that context. */
function locateNamedProfile(value: unknown, home: string): Extract<SandboxChoice, { kind: "box" }> {
  const typed = typeof value === "string" ? value.trim() : "";
  const path = typed.startsWith("~/") ? join(home, typed.slice(2)) : typed;
  if (!isAbsolute(path) || path.includes("\0")) throw new Error("Choose a Box profile folder or enter the full path to profile.toml.");
  let directory: string;
  try {
    const real = realpathSync(path);
    const stats = statSync(real);
    if (!stats.isDirectory() && (!stats.isFile() || basename(real) !== "profile.toml")) throw new Error("not a profile");
    directory = stats.isDirectory() ? real : dirname(real);
    if (!statSync(join(directory, "profile.toml")).isFile()) throw new Error("no profile.toml");
  } catch {
    throw new Error("No readable profile.toml at that location. Choose the folder that contains it.");
  }
  const profiles = dirname(directory);
  const profile = basename(directory);
  if (basename(profiles) !== "profiles" || !isNamedBoxProfile(profile)) {
    throw new Error("Choose a named profile under a Box home’s profiles folder. Install a loose profile in Box first so its policies and plugins stay together.");
  }
  return { kind: "box", profile, boxHome: dirname(profiles) };
}
