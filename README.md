# Karto

Notes, tasks and agents in one folder on your Mac.

Karto keeps notes and tasks as plain Markdown files in a folder you choose. Projects get a board (Backlog, In progress, Review, Done), notes link to each other with `[[links]]`, and every change keeps the earlier version. Claude Code, Codex and Claude can work in the same folder through Karto's MCP server. You decide per project what they may do, and what they change waits in Review until you accept it.

Download the app at [karto.my](https://karto.my). Karto is free while in beta.

- **Your files.** A note is a Markdown file you can open without Karto. Obsidian vaults work as they are.
- **No account.** Karto never uploads your notes: the beta has no sync. Agents use your own sign-in or API key.
- **Agents are optional.** Karto is a complete notes and tasks app without them.

## Build from source

Needs macOS on Apple silicon and Node.js 22.12 or newer.

```sh
npm ci
npm run dev
```

Other scripts:

```sh
npm test            # unit tests (Vitest)
npm run typecheck
npm run build
npm run test:e2e    # needs a display and a prior build
npm run package:mac # unsigned .app, .dmg and .zip in release/
```

Signing and notarizing a release build is described in [`docs/release-macos.md`](docs/release-macos.md).

## Layout

| Path | Role |
| --- | --- |
| `src/main` | Electron lifecycle, windows, menus, agent connections |
| `src/preload` | Typed bridge between the window and the main process |
| `src/renderer` | React interface. No Node access |
| `src/domain` | Notes, tasks, frontmatter, revisions, atomic writes |
| `src/storage` | Settings, paths and the file watcher |
| `src/indexer` | SQLite FTS5 search, in a utility process |
| `src/agents` | Codex and Claude clients and the task run loop |
| `src/mcp` | Karto's MCP server for agents |
| `src/sync` | End-to-end encrypted sync. Not in the beta |
| `cloudflare` | The sync server and the relay for Claude on the web, as Cloudflare Workers. Not in the beta |
| `schemas/codex` | Types generated from the Codex CLI |
| `fixtures/vault` | A synthetic vault for tests. No personal data |
| `docs/adr` | Design decisions |

## Feedback

Bug reports and ideas are welcome in [Issues](../../issues). Pull requests are not accepted: the license does not allow changed copies.

## License

The code is here so you can read it and check what Karto does. It is under the [PolyForm Strict License 1.0.0](LICENSE): you may read it and run it for noncommercial purposes, but not change it, distribute it or build on it.

The app from [karto.my](https://karto.my) is free to use, at work too: [APP-TERMS.md](APP-TERMS.md). The libraries it includes keep their own licenses: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
