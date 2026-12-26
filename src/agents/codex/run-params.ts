import type { SandboxMode } from '../../../schemas/codex/v2/SandboxMode'
import type { SandboxPolicy } from '../../../schemas/codex/v2/SandboxPolicy'
import type { AskForApproval } from '../../../schemas/codex/v2/AskForApproval'
import type { ThreadStartParams } from '../../../schemas/codex/v2/ThreadStartParams'
import type { TurnStartParams } from '../../../schemas/codex/v2/TurnStartParams'
import type { TurnInterruptParams } from '../../../schemas/codex/v2/TurnInterruptParams'

/** Scratch-only writes. The vault is not a writable root. */
export const RUN_SANDBOX_MODE = 'workspace-write' satisfies SandboxMode
export const RUN_APPROVAL = 'on-request' satisfies AskForApproval

export function runSandboxPolicy(scratch: string): SandboxPolicy {
  return {
    type: 'workspaceWrite',
    writableRoots: [scratch],
    networkAccess: false,
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: true,
  }
}

export function threadStartForRun(input: {
  cwd: string
  instructions: string
  model: string | null
}): ThreadStartParams {
  return {
    cwd: input.cwd,
    approvalPolicy: RUN_APPROVAL,
    sandbox: RUN_SANDBOX_MODE,
    developerInstructions: input.instructions.trim().length > 0 ? input.instructions : null,
    model: input.model,
  }
}

export function turnStartForRun(threadId: string, prompt: string, scratch: string): TurnStartParams {
  return {
    threadId,
    input: [{ type: 'text', text: prompt, text_elements: [] }],
    cwd: scratch,
    approvalPolicy: RUN_APPROVAL,
    sandboxPolicy: runSandboxPolicy(scratch),
  }
}

export function turnInterruptForRun(threadId: string, turnId: string): TurnInterruptParams {
  return { threadId, turnId }
}
