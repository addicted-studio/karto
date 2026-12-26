import type { ClaudeQuery } from './claude/types'
import type { GrokWebhook } from './grok/run'

export interface RunDeps {
  vaultRoot: string
  supportDirectory: string
  now?: () => Date
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  onUpdate?: () => void
  /** Runs Karto keeps going at once across all helpers. Defaults to APP_RUN_LIMIT. */
  appRunLimit?: number
  /** The user's Anthropic API key, read from the Keychain only when a Claude run starts. */
  claudeApiKey?: () => string | null
  /** Tests replace the Agent SDK's query() with a scripted one. */
  claudeQuery?: ClaudeQuery
  /** A Grok helper's routine webhook, read from the Keychain-backed store when a run is sent. */
  grokWebhook?: (helperId: string) => GrokWebhook | null
}

export interface RunStartResult {
  ok: boolean
  code: string
  message: string | null
  runId: string | null
}
