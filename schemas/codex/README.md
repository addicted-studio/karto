# Generated Codex app-server types

These files were produced by Codex CLI `0.166.0`:

```sh
codex app-server generate-ts --out schemas/codex
```

Regenerate them with `npm run codegen:codex`. Do not hand-edit the generated TypeScript. `PIN.txt` records the CLI version and the date the methods were checked against https://learn.chatgpt.com/docs/app-server.

Flow's runtime client uses the stable methods `initialize`, `initialized`, `account/read`, `thread/start`, `turn/start`, and `turn/interrupt`. A test reads `ClientRequest.ts` and `ClientNotification.ts` to make sure those names are still present. Outgoing values are typed by these files. The same CLI also emitted JSON Schema in [`../codex-json`](../codex-json), and the protocol fixture rejects a request that does not match it.
