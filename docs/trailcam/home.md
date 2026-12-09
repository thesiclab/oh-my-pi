# Trailcam home and OMP import

Trailcam CLI defaults to `~/.trailcam`. It sets `PI_CONFIG_DIR=.trailcam` before loading configuration. An existing `PI_CONFIG_DIR` is respected and interpreted as a path relative to your home, just as in OMP. An explicitly empty value retains OMP's `.omp` fallback; do not use that or deliberately point `PI_CONFIG_DIR`/`PI_CODING_AGENT_DIR` at OMP if you want isolation. Project-level `.omp/` directories are unchanged. If your XDG directories are initialized for Trailcam, they use `trailcam/`, not OMP's `omp/` namespace.

On the first interactive launch with an OMP home and no Trailcam home, press Enter to copy or `n` to start fresh. There is no prompt or import without a terminal. Trailcam creates its own home and prints how to import later. An alternate `PI_CONFIG_DIR` is never populated automatically.

```sh
trailcam import-omp --dry-run    # list planned copies and skips; write nothing
trailcam import-omp              # show the plan and require an explicit yes
trailcam import-omp --link       # advanced: share selected assets by symlink
```

Manual import copies missing entries into the active home, even after a first run: existing files are never overwritten. Relative layout is retained so OMP extensions, themes, skills, and config can be used as-is. Quit OMP before importing so its SQLite databases and write-ahead logs form a consistent snapshot. Copy mode never writes to, renames, or deletes entries in `~/.omp`. Ordinary file and directory permissions are preserved; auth, credential, token and secret files, `.env`, config YAML, `agent.db` and its journal, and private key files are copied with mode `0600` on POSIX. The plan prints paths, not file contents.

Excluded: sockets and other special files; cache, log and lock directories; `.log` files and rotations, lock/PID files and SQLite shared-memory sidecars; model cache and transcript index databases; the OMP install ID and QA queue; and session `.jsonl`, `.jsonl.gz` and `.jsonl.zst` files larger than 16 MiB on disk. Internal symlinks are copied from their targets; dangling, cyclic and external links are skipped. An import interrupted partway through can be rerun to fill missing files. State already moved outside `~/.omp` (for example, into OMP XDG directories) is not imported.

`--link` leaves the homes independent and copies config, credentials, and state. It only symlinks ordinary asset files in commands, extensions, prompts, skills and themes. Changes in OMP are visible through those links. Editing a linked asset **through** its Trailcam path edits the OMP target; replace the link with a copy before editing if you want independent versions. Use the default copy mode if you do not want shared files.

See [network defaults](network.md) for updates and opted-in features.
