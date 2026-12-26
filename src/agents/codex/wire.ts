import { FLOW_CLIENT_NAME, FLOW_CLIENT_TITLE, FLOW_VERSION } from '../../shared/version'
import type { ClientNotification } from '../../../schemas/codex/ClientNotification'
import type { InitializeParams } from '../../../schemas/codex/InitializeParams'
import type { AskForApproval } from '../../../schemas/codex/v2/AskForApproval'
import type { GetAccountParams } from '../../../schemas/codex/v2/GetAccountParams'
import type { SandboxMode } from '../../../schemas/codex/v2/SandboxMode'
import type { SandboxPolicy } from '../../../schemas/codex/v2/SandboxPolicy'
import type { ThreadStartParams } from '../../../schemas/codex/v2/ThreadStartParams'
import type { TurnInterruptParams } from '../../../schemas/codex/v2/TurnInterruptParams'
import type { TurnStartParams } from '../../../schemas/codex/v2/TurnStartParams'

/**
 * thread/start.sandbox is a SandboxMode string ("read-only").
 * turn/start.sandboxPolicy is a SandboxPolicy object whose type tag is
 * camelCase ("readOnly"). Field names stay camelCase. Approval values such
 * as "on-request" are kebab-case. These constants are checked against the
 * generated 0.166.0 types.
 */
export const READ_ONLY_SANDBOX_MODE = 'read-only' satisfies SandboxMode
export const READ_ONLY_SANDBOX_POLICY = {
  type: 'readOnly',
  networkAccess: false,
} satisfies SandboxPolicy
export const NEVER_APPROVAL = 'never' satisfies AskForApproval

export function initializeParams(): InitializeParams {
  return {
    clientInfo: {
      name: FLOW_CLIENT_NAME,
      title: FLOW_CLIENT_TITLE,
      version: FLOW_VERSION,
    },
    capabilities: null,
  }
}

export function initializedNotification(): ClientNotification {
  return { method: 'initialized' }
}

export function accountReadParams(): GetAccountParams {
  return { refreshToken: false }
}

export function threadStartParams(cwd: string | undefined): ThreadStartParams {
  return {
    cwd: cwd ?? null,
    approvalPolicy: NEVER_APPROVAL,
    sandbox: READ_ONLY_SANDBOX_MODE,
  }
}

export function turnStartParams(threadId: string, prompt: string): TurnStartParams {
  return {
    threadId,
    input: [{ type: 'text', text: prompt, text_elements: [] }],
    approvalPolicy: NEVER_APPROVAL,
    sandboxPolicy: READ_ONLY_SANDBOX_POLICY,
  }
}

export function turnInterruptParams(threadId: string, turnId: string): TurnInterruptParams {
  return { threadId, turnId }
}
