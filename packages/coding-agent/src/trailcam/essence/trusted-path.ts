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
  const deadline = performance.now() + 500;
  let remaining = 16_384;
  const directories = [root];
  while (directories.length) {
    const directory = directories.pop()!;
    const dir = fs.opendirSync(directory);
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        if (--remaining < 0 || performance.now() >= deadline) return false;
        const st = fs.lstatSync(path.join(directory, entry.name));
        if (!trustedOwner(st) || st.mode & 0o022) return false;
        if (st.isDirectory()) directories.push(path.join(directory, entry.name));
        else if (!st.isFile()) return false;
      }
    } finally {
      dir.closeSync();
    }
  }
  return true;
}
