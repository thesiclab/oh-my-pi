import * as fs from "node:fs";
import * as path from "node:path";

function trustedOwner(st: fs.Stats): boolean {
  return st.uid === 0 || st.uid === process.geteuid?.();
}

/** The selected directory and every name leading to it must be controlled by root or the caller. A sticky ancestor protects an already-existing trusted child (e.g. /tmp/private-home). */
export function trustedDirectory(directory: string): boolean {
  for (let at = directory; ; at = path.dirname(at)) {
    const st = fs.lstatSync(at, { throwIfNoEntry: false });
    if (
      !st?.isDirectory() ||
      !trustedOwner(st) ||
      ((st.mode & 0o022) !== 0 && (at === directory || !(st.mode & 0o1000)))
    )
      return false;
    if (at === path.dirname(at)) return true;
  }
}

/** Python can import siblings, extension modules and bytecode; trusting just the entry script isn't sufficient. */
export function trustedPackage(root: string): boolean {
  if (!trustedDirectory(root)) return false;
  const directories = [root];
  while (directories.length) {
    const directory = directories.pop()!;
    for (const name of fs.readdirSync(directory)) {
      const file = path.join(directory, name);
      const st = fs.lstatSync(file);
      if (!trustedOwner(st) || st.mode & 0o022) return false;
      if (st.isDirectory()) directories.push(file);
      else if (!st.isFile()) return false;
    }
  }
  return true;
}
