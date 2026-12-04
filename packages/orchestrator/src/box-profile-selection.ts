import { readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { BoxProfileOperation, BoxProfileOutcome, SandboxChoice, SandboxSelectionFacts } from "@pi-central/protocol";
import { boxProfilesDir } from "./box-profile-generate.ts";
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

  constructor(config: Config, selection: SandboxSelectionConfig, boxHome = selection.box?.boxHome ?? process.env.BOX_HOME) {
    this.#config = config;
    this.#selection = selection;
    this.#active = config.sandbox.kind === "box" ? {
      kind: "box", profile: config.sandbox.profile,
      ...(config.sandbox.boxHome === undefined ? {} : { boxHome: config.sandbox.boxHome }),
    } : { kind: "safehouse" };
    this.#saved = selection.saved;
    this.#boxHome = boxHome;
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
    const dir = this.#boxHome === undefined ? boxProfilesDir(this.#config.home) : resolve(this.#boxHome, "profiles");
    const starter = this.#starter.facts();
    const canCreateStarter = this.#active.kind === "safehouse" && this.#saved?.kind !== "box";
    try {
      const profiles = readdirSync(dir).filter(isNamedBoxProfile).sort().flatMap((profile) => {
        const facts = new BoxProfileSetup(this.#config, { ...box, profile }, this.#boxHome).facts();
        return facts.state === "present" ? [facts] : [];
      });
      return { ...result, box: { starter, canCreateStarter, profiles } };
    } catch (error) {
      return { ...result, box: {
        starter, canCreateStarter, profiles: [],
        ...((error as NodeJS.ErrnoException).code === "ENOENT" ? {} : { message: (error as Error).message }),
      } };
    }
  }

  operate(client: object, operation: SelectionOperation): BoxProfileOutcome {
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
        const result = setup.operate(client, { action: "validate", ...(operation.cwd === undefined ? {} : { cwd: operation.cwd }) }, () => {});
        if (result.status === "validated" && result.validation.status === "accepted") this.#save(chosen);
        return result;
      }
      let result: BoxProfileOutcome;
      let profile = box.profile;
      if (operation.action === "previewSelection") {
        return this.#starter.operate(client, { action: "preview", ...(operation.cwd === undefined ? {} : { cwd: operation.cwd }) }, () => {});
      } else if (operation.action === "createSelection") {
        result = this.#starter.operate(client, { action: "create", ticket: operation.ticket }, () => {});
      } else {
        if (!isNamedBoxProfile(operation.profile)) throw new Error("Choose an existing named Box profile.");
        profile = operation.profile;
        result = new BoxProfileSetup(this.#config, { ...box, profile }, this.#boxHome)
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

  #save(choice: SandboxChoice): void {
    saveSandboxChoice(this.#config.stateRoot, choice);
    this.#saved = choice;
  }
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
