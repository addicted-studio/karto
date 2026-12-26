/** The relay's store in memory: for tests and for running a relay on a Mac by hand. */
import type { RelayClient, RelayConsent, RelayGrant, RelayStore, RelayToken } from './relay'

export class MemoryRelayStore implements RelayStore {
  private secret: string | null = null
  seen: number | null = null
  readonly clients = new Map<string, RelayClient>()
  readonly consents = new Map<string, RelayConsent>()
  readonly grants = new Map<string, RelayGrant>()
  readonly tokens = new Map<string, RelayToken>()

  async secretHash() { return this.secret }
  async setSecretHash(hash: string) { this.secret = hash }
  async lastSeen() { return this.seen }
  async getClient(id: string) { return this.clients.get(id) ?? null }
  async countClients() { return this.clients.size }
  async putClient(client: RelayClient) { this.clients.set(client.id, client) }
  async getConsent(id: string) { return this.consents.get(id) ?? null }
  async putConsent(consent: RelayConsent) { this.consents.set(consent.id, consent) }
  async putGrant(grant: RelayGrant) { this.grants.set(grant.codeHash, grant) }
  async takeGrant(codeHash: string) {
    const grant = this.grants.get(codeHash) ?? null
    this.grants.delete(codeHash)
    return grant
  }
  async getToken(hash: string) { return this.tokens.get(hash) ?? null }
  async putToken(token: RelayToken) { this.tokens.set(token.hash, token) }
  async dropFamily(family: string) {
    for (const [hash, token] of this.tokens) if (token.family === family) this.tokens.delete(hash)
  }
  async clearAuth() {
    this.clients.clear()
    this.consents.clear()
    this.grants.clear()
    this.tokens.clear()
  }
}
