/**
 * Codex app-server wire methods used by Karto.
 *
 * Checked against the stable surface of
 * https://learn.chatgpt.com/docs/app-server on 2026-11-01.
 * The transport is newline-delimited JSON-RPC with the "jsonrpc":"2.0"
 * header omitted. Karto does not opt into capabilities.experimentalApi.
 *
 * When the Codex CLI is installed, `npm run codegen:codex` can refresh
 * schemas/codex from `codex app-server generate-ts`. Hand-written types in
 * ./types.ts stay limited to the fields this spike reads.
 */
export const CODEX_METHODS = {
  initialize: 'initialize',
  initialized: 'initialized',
  accountRead: 'account/read',
  threadStart: 'thread/start',
  turnStart: 'turn/start',
  turnInterrupt: 'turn/interrupt',
} as const

export type CodexMethodName = (typeof CODEX_METHODS)[keyof typeof CODEX_METHODS]

export const CODEX_DOCS_URL = 'https://learn.chatgpt.com/docs/app-server'
export const CODEX_DOCS_CHECKED_ON = '2026-11-01'
