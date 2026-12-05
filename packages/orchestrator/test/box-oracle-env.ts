import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** Profile resolution must not depend on collections or plugins installed in the operator's Box home. */
export function boxOracleEnv(boxHome: string): NodeJS.ProcessEnv {
  for (const dir of ["external", "plugins"]) mkdirSync(join(boxHome, dir), { recursive: true });
  return { ...process.env, BOX_HOME: boxHome };
}
