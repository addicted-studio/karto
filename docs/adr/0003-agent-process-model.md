# ADR 0003: Agent process model

Date: 2026-11-01
Status: Accepted

## Context

Codex is the first adapter and speaks the official `codex app-server` protocol over stdio. The renderer must not get a shell. An adapter failure must not take the editor down. A missing login must not be reported as a successful run.

## Decision

- The renderer has context isolation, no Node integration, and no shell IPC.
- The agent host is an Electron utility process. It owns the Codex child process. The indexer is a second utility process and is the only place `better-sqlite3` is opened.
- The Codex client sends `initialize`, then the `initialized` notification, then `account/read`. If there is no account and OpenAI auth is required, it returns `not_logged_in` and does not call `thread/start`.
- A turn uses `thread/start`, `turn/start`, and streamed notifications. `turn/interrupt` is supported. Approval requests are recorded and are not granted automatically.
- `thread/start` sends `sandbox` as a `SandboxMode` string (`read-only`). `turn/start` sends `sandboxPolicy` as an object whose `type` is camelCase (`readOnly`). `approvalPolicy` values such as `on-request` stay kebab-case. The builders are typed by the generated 0.166.0 schemas, and the protocol fixture checks the outgoing JSON against `schemas/codex-json`.
- Capability flags start false. They flip only for behavior a real session actually produced. Subagent nodes are not invented from message text.
- Method names are the stable names from the 2026-11-01 app-server docs and from `codex app-server generate-ts` at CLI 0.166.0. The wire format omits the `jsonrpc` header.
- Protocol fixtures exist so the client can be tested without a login. `npm run probe:codex` refuses those fixtures and talks only to a real `codex` binary.

## Stage 4

The task run loop lives in the main process, in the same module `npm run verify:codex-loop` imports. That keeps one implementation for the app and the Mac check. The Codex child is still a separate process. A protocol failure is stored as a failed run and does not close the window. `runs.sqlite` is opened with `better-sqlite3` in the main process, under `vaults/<vault id>/`. The search index stays in the indexer utility process and is still keyed by a hash of the folder path. Rebuilding that index does not delete run history. The Stage 0 probe remains in the agent-host utility process.

A run does not use the read-only probe sandbox. `thread/start` sends `sandbox: "workspace-write"`. `turn/start` sends `sandboxPolicy: { type: "workspaceWrite", writableRoots: [scratch] }`. The scratch directory is outside the vault. Approval policy is `on-request`, and Flow does not answer for the user.

## Consequences

Stage 0 can prove the process split and the login check. It cannot prove a completed Codex turn until someone runs the probe on a Mac that is signed in. The Linux run records that blocker instead of substituting a mock success. Stage 4 proves the rest of the loop against a schema-checked fake. The real loop is `npm run verify:codex-loop` on a signed-in Mac.
