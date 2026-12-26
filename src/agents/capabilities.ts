export interface AgentCapabilities {
  start: boolean
  resume: boolean
  interrupt: boolean
  approvals: boolean
  liveEvents: boolean
  subagentTree: boolean
  plan: boolean
  resultDelivery: boolean
}

export const UNVERIFIED_CAPABILITIES: AgentCapabilities = {
  start: false,
  resume: false,
  interrupt: false,
  approvals: false,
  liveEvents: false,
  subagentTree: false,
  plan: false,
  resultDelivery: false,
}

export function capabilitiesFromObservedEvents(methods: string[], finalStatus: string | null): AgentCapabilities {
  const seen = new Set(methods)
  const completed = finalStatus === 'completed'
  const interrupted = finalStatus === 'interrupted'
  return {
    start: completed || interrupted,
    resume: false,
    interrupt: interrupted,
    approvals: [...seen].some((method) => method.includes('Approval') || method === 'item/tool/requestUserInput'),
    liveEvents: [...seen].some((method) => method.startsWith('item/') || method === 'turn/started' || method === 'turn/completed'),
    subagentTree: false,
    plan: seen.has('turn/plan/updated'),
    resultDelivery: completed,
  }
}
