/** Claude on the web and phone: what Settings → Agents shows of the relay. The relay's secret never comes here. */

/** Karto's own relay. Deployed from cloudflare/relay.toml. */
export const HOSTED_RELAY_SERVER = 'https://karto-relay.karto.workers.dev'

/** Where Claude reaches that relay: karto.my passes these paths on. The Mac's own socket goes to the relay directly. */
const HOSTED_RELAY_ADDRESS = 'https://karto.my'

/** The connector address for Claude. */
export function relayAddress(server: string, relayId: string): string {
  return `${server === HOSTED_RELAY_SERVER ? HOSTED_RELAY_ADDRESS : server}/r/${relayId}/mcp`
}

/** Claude's own "Add custom connector" window with the name and the address filled in. The person presses Add there. */
export function claudeConnectLink(address: string): string {
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Karto&connectorUrl=${encodeURIComponent(address)}`
}

export interface RelayConsentView {
  id: string
  code: string
  client: string
  at: string
}

export interface RelayStatus {
  /** False in the beta, which has no online features: the window shows nothing of the relay. */
  offered: boolean
  /** False when this Mac cannot keep the relay's secret safely. */
  available: boolean
  enabled: boolean
  /** The address to paste into claude.ai as a custom connector. */
  url: string | null
  online: boolean
  helperId: string | null
  /** Sign-ins waiting for the person to allow their code. */
  consents: RelayConsentView[]
  lastCallAt: string | null
  message: string | null
}
