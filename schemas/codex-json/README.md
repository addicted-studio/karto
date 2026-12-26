# Generated Codex app-server JSON Schema

These files were produced by Codex CLI `0.166.0`:

```sh
codex app-server generate-json-schema --out <dir>
```

`npm run codegen:codex` refreshes them together with `schemas/codex`. Do not hand-edit.

`ClientRequest.json` is the JSON-RPC request union. `ClientNotification.json` is the client notification union. The protocol fixture validates every outgoing app-server message against these files. Field names in the schema are camelCase. Enum values are not: `thread/start` `sandbox` is a `SandboxMode` string (`read-only`, `workspace-write`, `danger-full-access`), while `turn/start` `sandboxPolicy` is an object whose `type` is camelCase (`readOnly`, `workspaceWrite`, `dangerFullAccess`, `externalSandbox`). `approvalPolicy` uses `never`, `on-request`, and `untrusted`.
