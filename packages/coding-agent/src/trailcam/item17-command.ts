import launcher from "./item17-launch.py" with { type: "text" };
import release from "./item17-release.json";

const usage =
  "Usage: trailcam item17 prepare|install|uninstall\n  prepare    Verify release files without sudo.\n  install    Review and install the empty system credential pipe.\n  uninstall  Review and remove this native installation.\n";

export function runItem17Command(args: string[]): number {
  const [action] = args;
  if (args.length === 1 && (action === "--help" || action === "-h")) {
    process.stdout.write(usage);
    return 0;
  }
  if (
    args.length !== 1 ||
    !action ||
    !["prepare", "install", "uninstall"].includes(action)
  ) {
    process.stderr.write(usage);
    return 2;
  }
  if (process.platform !== "linux" || process.arch !== "x64") {
    process.stderr.write(
      "Item 17 requires Linux x64 with systemd. Your Trailcam installation is unchanged.\n",
    );
    return 1;
  }
  try {
    return Bun.spawnSync(
      [
        "/usr/bin/python3",
        "-ISB",
        "-c",
        `RELEASE = ${JSON.stringify(release)}\n${launcher}`,
        action,
      ],
      {
        cwd: "/",
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      },
    ).exitCode;
  } catch (error) {
    console.error(
      "Cannot start the Item 17 installer (requires /usr/bin/python3):",
      error instanceof Error ? error.message : String(error),
    );
    return 1;
  }
}
