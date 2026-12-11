import * as fs from "node:fs";
import * as path from "node:path";
import { normalizeProfileName } from "@oh-my-pi/pi-utils/dirs";
import { withFileLock } from "@oh-my-pi/pi-utils/file-lock";
import { writeFileAtomically } from "../../utils/atomic-file";
import { isProjectPath } from "../trust-store";
import type { Scope } from "./client";
import { type LearningGrant, validGrant } from "./learning-owners";

export type Consent =
  | { mode: "off" }
  | { mode: "read-only"; path: string; scope: Scope; learning: false }
  | {
      mode: "fresh";
      path: string;
      scope: Scope;
      learning: LearningGrant | false;
    };
function valid(value: unknown): value is Consent {
  if (!value || typeof value !== "object" || !("mode" in value)) return false;
  return (
    value.mode === "off" ||
    ((value.mode === "fresh" || value.mode === "read-only") &&
      "scope" in value &&
      (value.scope === "work" || value.scope === "personal") &&
      "learning" in value &&
      (value.learning === false ||
        (value.mode === "fresh" &&
          validGrant(value.learning) &&
          value.learning.scope === value.scope)) &&
      "path" in value &&
      typeof value.path === "string" &&
      path.isAbsolute(value.path) &&
      path.normalize(value.path) === value.path)
  );
}
/** Never resolve consent from project settings, dotenv, or an extension's working directory. */
export class EssenceProfile {
  readonly name: string;
  readonly #home: string;
  readonly #dirs: string[];
  readonly file: string;
  readonly freshPath: string;
  constructor(
    home: string,
    name: string | undefined,
    readonly cwd: string,
  ) {
    const profile = normalizeProfileName(name);
    this.name = profile ?? "default";
    this.#home = fs.realpathSync.native(home);
    // The ordinary Trailcam config tree can legitimately be group-writable.
    // Keep consent and new stores beneath a separately owned private root.
    this.#dirs = [".trailcam-essence", this.name];
    const root = path.join(this.#home, ...this.#dirs);
    this.file = path.join(root, "essence-consent.json");
    this.freshPath = path.join(root, "essence-store");
  }
  #parents(create: boolean) {
    if (isProjectPath(this.file, this.file, this.cwd))
      throw new Error("Profile settings must be outside the project.");
    let at = this.#home;
    for (const name of this.#dirs) {
      at = path.join(at, name);
      if (create) fs.mkdirSync(at, { recursive: true, mode: 0o700 });
      const st = fs.lstatSync(at, { throwIfNoEntry: false });
      if (!st) return false;
      if (!st.isDirectory() || st.uid !== process.getuid?.() || st.mode & 0o022)
        throw new Error(
          "Unsafe Essence profile directory. Check ownership and permissions.",
        );
    }
    return true;
  }
  read(): Consent | undefined {
    if (!this.#parents(false)) return;
    let fd: number;
    try {
      fd = fs.openSync(
        this.file,
        fs.constants.O_RDONLY |
          fs.constants.O_NOFOLLOW |
          fs.constants.O_NONBLOCK,
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new Error("Cannot safely open Essence profile settings.");
    }
    try {
      const stat = fs.fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        stat.mode & 0o077 ||
        stat.nlink !== 1 ||
        stat.size > 16384
      )
        throw new Error("Unsafe profile settings.");
      const saved = JSON.parse(fs.readFileSync(fd, "utf8"));
      if (saved?.version !== 1 || !valid(saved.consent))
        throw new Error("Invalid profile settings.");
      return saved.consent;
    } catch {
      throw new Error(
        "Invalid or unsafe Essence settings. Check the profile's essence-consent.json file.",
      );
    } finally {
      fs.closeSync(fd);
    }
  }
  /** Recheck consent under the profile lock before touching the store or committing a choice. */
  async save(
    previous: Consent | undefined,
    next: Consent,
    prepare?: () => Promise<void>,
  ) {
    this.#parents(true);
    await withFileLock(this.file, async () => {
      if (JSON.stringify(this.read()) !== JSON.stringify(previous))
        throw new Error(
          "Profile consent changed in another session. Open /essence again.",
        );
      await prepare?.();
      await writeFileAtomically(
        this.file,
        JSON.stringify({ version: 1, consent: next }) + "\n",
      );
    });
  }
}
