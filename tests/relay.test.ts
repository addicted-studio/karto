import { describe, expect, it } from 'vitest'
import { applyConsentAnswer, handleRelay, macAllowed, pkceChallenge, sha256Hex, type MacLink } from '../src/relay/relay'
import { MemoryRelayStore } from '../src/relay/memory-store'
import type { RelayToMac } from '../src/relay/protocol'
import { claudeConnectLink, HOSTED_RELAY_SERVER, relayAddress } from '../src/shared/relay'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const HOST = 'https://relay.test'
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'

function setup(options: { online?: boolean } = {}) {
  const store = new MemoryRelayStore()
  const sent: RelayToMac[] = []
  const calls: unknown[] = []
  let online = options.online ?? true
  let clock = Date.parse('2026-12-15T12:00:00Z')
  const mac: MacLink = {
    online: () => online,
    send: (message) => { sent.push(message) },
    call: async (body) => {
      calls.push(body)
      return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: (body as { id: number }).id, result: { tools: [] } }) }
    },
  }
  const deps = { store, mac, now: () => clock }
  const go = (path: string, init: RequestInit = {}) => handleRelay(new Request(`${HOST}${path}`, init), deps)
  return { store, sent, calls, deps, go, setOnline: (value: boolean) => { online = value }, tick: (ms: number) => { clock += ms } }
}

async function registerMac(go: ReturnType<typeof setup>['go'], secret = 'mac-secret') {
  return go(`/r/${ID}/register`, { method: 'POST', body: JSON.stringify({ secret_hash: await sha256Hex(secret) }) })
}

/** Claude's side of the dance: register, authorize, the person says yes in Karto, exchange the code. */
async function signIn(s: ReturnType<typeof setup>) {
  const registered = await s.go(`/r/${ID}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK] }) })
  const client = await registered.json() as { client_id: string }
  const verifier = 'a'.repeat(20) + 'verifier-that-is-long-enough-for-pkce'
  const query = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: CALLBACK, code_challenge: await pkceChallenge(verifier), code_challenge_method: 'S256', state: 'xyz', resource: `${HOST}/r/${ID}/mcp` })
  const page = await s.go(`/r/${ID}/oauth/authorize?${query}`)
  const consent = s.sent.find((message) => message.type === 'consent') as Extract<RelayToMac, { type: 'consent' }>
  return { client, verifier, page, consent }
}

describe('Karto Relay', () => {
  it('answers 401 with where to sign in, and describes itself for OAuth discovery', async () => {
    const s = setup()
    expect((await s.go(`/r/${ID}/mcp`, { method: 'POST', body: '{}' })).status).toBe(404)
    expect((await registerMac(s.go)).status).toBe(201)
    expect((await registerMac(s.go)).status).toBe(200)
    expect((await registerMac(s.go, 'someone-else')).status).toBe(409)
    const bare = await s.go(`/r/${ID}/mcp`, { method: 'POST', body: '{}' })
    expect(bare.status).toBe(401)
    expect(bare.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${HOST}/.well-known/oauth-protected-resource/r/${ID}/mcp"`)
    const resource = await (await s.go(`/.well-known/oauth-protected-resource/r/${ID}/mcp`)).json() as Record<string, unknown>
    expect(resource.resource).toBe(`${HOST}/r/${ID}/mcp`)
    const server = await (await s.go(`/.well-known/oauth-authorization-server/r/${ID}`)).json() as Record<string, unknown>
    expect(server).toMatchObject({ issuer: `${HOST}/r/${ID}`, registration_endpoint: `${HOST}/r/${ID}/oauth/register`, code_challenge_methods_supported: ['S256'] })
  })

  it('signs Claude in with a code the person allows in Karto, then hands calls to the Mac', async () => {
    const s = setup()
    await registerMac(s.go)
    const { client, verifier, page, consent } = await signIn(s)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain(consent.code)
    expect(consent.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    const pending = await (await s.go(`/r/${ID}/oauth/wait?request=${consent.id}`)).json() as { state: string }
    expect(pending.state).toBe('pending')
    await applyConsentAnswer(s.store, consent.id, true, Date.parse('2026-12-15T12:00:00Z'))
    const approved = await (await s.go(`/r/${ID}/oauth/wait?request=${consent.id}`)).json() as { state: string; redirect: string }
    expect(approved.state).toBe('approved')
    const back = new URL(approved.redirect)
    expect(back.origin + back.pathname).toBe(CALLBACK)
    expect(back.searchParams.get('state')).toBe('xyz')
    // The page cannot be reloaded for a second code.
    expect(((await (await s.go(`/r/${ID}/oauth/wait?request=${consent.id}`)).json()) as { state: string }).state).toBe('expired')

    const form = (values: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values).toString() })
    const code = back.searchParams.get('code')!
    const wrong = await s.go(`/r/${ID}/oauth/token`, form({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: CALLBACK, code_verifier: 'wrong'.repeat(10) }))
    expect(wrong.status).toBe(400)
    // The wrong verifier spent the code: a code is good for one try.
    const reused = await s.go(`/r/${ID}/oauth/token`, form({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: CALLBACK, code_verifier: verifier }))
    expect(((await reused.json()) as { error: string }).error).toBe('invalid_grant')

    // Again, properly this time.
    s.sent.length = 0
    const second = await signIn(s)
    await applyConsentAnswer(s.store, second.consent.id, true, Date.parse('2026-12-15T12:00:00Z'))
    const code2 = new URL(((await (await s.go(`/r/${ID}/oauth/wait?request=${second.consent.id}`)).json()) as { redirect: string }).redirect).searchParams.get('code')!
    const tokens = await (await s.go(`/r/${ID}/oauth/token`, form({ grant_type: 'authorization_code', code: code2, client_id: second.client.client_id, redirect_uri: CALLBACK, code_verifier: second.verifier }))).json() as { access_token: string; refresh_token: string; expires_in: number }
    expect(tokens.expires_in).toBe(3600)

    const call = await s.go(`/r/${ID}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }) })
    expect(call.status).toBe(200)
    expect(await call.json()).toMatchObject({ id: 3, result: { tools: [] } })
    expect(s.calls).toEqual([{ jsonrpc: '2.0', id: 3, method: 'tools/list' }])

    // Refresh turns over; the old refresh token used again ends the whole sign-in.
    const refreshed = await (await s.go(`/r/${ID}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: second.client.client_id }))).json() as { access_token: string }
    expect(refreshed.access_token).toBeTruthy()
    const replay = await s.go(`/r/${ID}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: second.client.client_id }))
    expect(((await replay.json()) as { error: string }).error).toBe('invalid_grant')
    expect((await s.go(`/r/${ID}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${refreshed.access_token}` }, body: '{}' })).status).toBe(401)
  })

  it('says the Mac is offline at once, refuses foreign redirects, and Revoke ends every sign-in', async () => {
    const s = setup()
    await registerMac(s.go)
    const bad = await s.go(`/r/${ID}/oauth/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }) })
    expect(bad.status).toBe(400)
    const { consent } = await signIn(s)
    await applyConsentAnswer(s.store, consent.id, true, Date.parse('2026-12-15T12:00:00Z'))
    const { redirect } = await (await s.go(`/r/${ID}/oauth/wait?request=${consent.id}`)).json() as { redirect: string }
    const clientId = [...s.store.clients.keys()][0]!
    const verifierFor = async () => 'a'.repeat(20) + 'verifier-that-is-long-enough-for-pkce'
    const tokens = await (await s.go(`/r/${ID}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(redirect).searchParams.get('code')!, client_id: clientId, redirect_uri: CALLBACK, code_verifier: await verifierFor() }).toString() })).json() as { access_token: string }
    s.setOnline(false)
    s.store.seen = Date.parse('2026-12-15T07:43:00Z')
    const offline = await (await s.go(`/r/${ID}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call' }) })).json() as { id: number; error: { message: string } }
    expect(offline.id).toBe(9)
    expect(offline.error.message).toContain('offline since 2026-12-15 07:43 UTC')
    await s.store.clearAuth()
    expect((await s.go(`/r/${ID}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}` }, body: '{}' })).status).toBe(401)
  })

  it('names karto.my in sign-in when a call comes through it, and ignores any other forwarded host', async () => {
    const s = setup()
    await registerMac(s.go)
    const ask = async (host: string) => {
      const init = { headers: { 'x-forwarded-host': host } }
      const resource = await (await s.go(`/.well-known/oauth-protected-resource/r/${ID}/mcp`, init)).json() as { resource: string; authorization_servers: string[] }
      const server = await (await s.go(`/.well-known/oauth-authorization-server/r/${ID}`, init)).json() as { issuer: string; token_endpoint: string }
      const refused = await s.go(`/r/${ID}/mcp`, { method: 'POST', ...init })
      return [resource.resource, resource.authorization_servers[0], server.issuer, server.token_endpoint, refused.headers.get('www-authenticate')]
    }
    const named = (origin: string) => [`${origin}/r/${ID}/mcp`, `${origin}/r/${ID}`, `${origin}/r/${ID}`, `${origin}/r/${ID}/oauth/token`, `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/r/${ID}/mcp"`]
    expect(await ask('karto.my')).toEqual(named('https://karto.my'))
    expect(await ask('evil.example')).toEqual(named(HOST))
    expect(relayAddress(HOSTED_RELAY_SERVER, ID)).toBe(`https://karto.my/r/${ID}/mcp`)
    expect(relayAddress(HOST, ID)).toBe(`${HOST}/r/${ID}/mcp`)
  })

  it('opens Claude with the name and the whole address filled in', () => {
    const address = `${HOST}/r/${ID}/mcp`
    const link = claudeConnectLink(address)
    expect(link).toContain(`connectorUrl=https%3A%2F%2Frelay.test%2Fr%2F${ID}%2Fmcp`)
    const url = new URL(link)
    expect(url.origin + url.pathname).toBe('https://claude.ai/customize/connectors')
    expect(Object.fromEntries(url.searchParams)).toEqual({ modal: 'add-custom-connector', connectorName: 'Karto', connectorUrl: address })
  })

  it('lets only the Mac with the secret open the socket', async () => {
    const s = setup()
    await registerMac(s.go)
    expect(await macAllowed(new Request(`${HOST}/r/${ID}/socket`, { headers: { authorization: 'Bearer mac-secret' } }), s.store)).toBe(true)
    expect(await macAllowed(new Request(`${HOST}/r/${ID}/socket`, { headers: { authorization: 'Bearer guess' } }), s.store)).toBe(false)
    expect(await macAllowed(new Request(`${HOST}/r/${ID}/socket`), s.store)).toBe(false)
  })
})
