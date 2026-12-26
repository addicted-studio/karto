# ADR 0002: Storage

Date: 2026-11-01
Status: Accepted

## Context

The vault is the user's folder of Markdown files. Flow also needs a rebuildable search index, durable run history, and previous versions of files it edits. Those must not be mixed together, and a read must not change mtime.

## Decision

- The vault stays the source of truth. Scanning it uses read-only file descriptors. It does not create `.flow` or rewrite notes.
- `.flow/` inside the vault is reserved for Flow metadata (`vault.json`, projects, boards, helpers) and is created only when the user sets Flow up. Stage 0 does not create it. Secrets do not go there.
- `index.sqlite` is rebuildable. It will live under Application Support, divided by vault id (`~/Library/Application Support/Flow/vaults/<id>/` on macOS). Deleting it must not delete notes or run history.
- Run history (`runs.sqlite`) is durable and separate from the index. Stage 0 does not write it yet.
- Every Flow write goes through one service: compare a base revision (mtime in nanoseconds, size, and SHA-256), copy the previous bytes to the backup directory, write a temp file in the same directory, fsync, and rename over the target. A mismatch throws `WriteConflictError`, leaves the file as it is, and keeps the attempted bytes on the error.
- Symlinks are not followed for reads or writes. Duplicate task ids are reported and are not resolved by picking a file.

## Consequences

Atomic rename avoids a half-written file. It does not lock Obsidian or an agent that writes the same path at the same moment. The conflict error is the point where a later UI shows both versions.

## Stage 2

Creating a task, a project, or a board setting is the moment Flow sets the folder up. The first of those writes `.flow/vault.json`, `projects.json`, and `boards.json` if they are missing. Opening, searching, and viewing do not. A corrupt `.flow` file is shown and left in place. A rejected save, including a revision conflict, does not overwrite the note. The attempted text is kept under Application Support (`conflicts/`), outside the vault, so a failed save does not create `.flow`.

## Stage 3

`index.sqlite` lives under Application Support at `indexes/<sha256(vault path)>/`. It is created when the folder is searched or opened, not inside the vault, and not by writing `.flow`. The key is the folder path because a vault id does not exist until the user adds a task, project, or board. Deleting the sqlite file and rebuilding does not change notes, tasks, or run history. Previous versions of notes Flow saves are under `file-versions/<vault hash>/`, separate from task versions under `vaults/<vault id>/versions/`. A conflict copy stays in `conflicts/`, outside the vault.

## Stage 1

The last opened folder is stored in `settings.json` at the Application Support root (`schema`, `vaultPath`). That file is created when the user chooses or forgets a folder. Browsing does not create it, and it is not written inside the vault. Per-vault `index.sqlite` is still unused, because Stage 1 does not create `.flow/vault.json` or a vault id. `FLOW_SETTINGS_DIR` overrides the directory for tests. `FLOW_E2E=1` together with `FLOW_E2E_PICK` makes the folder button return a path without the system dialog; a normal launch never reads those variables as a vault.
