/**
 * The relay's HTTP side, platform-free: OAuth 2.1 for one Karto (dynamic client registration, PKCE S256, refresh
 * tokens that turn over on every use), the MCP address that hands each call to the Mac, and the Mac's own
 * registration. The Worker gives it a store and a link to the Mac's socket; the tests give it memory.
 *
 * One relay id is one Karto on one Mac. Addresses:
 *   /r/<id>/mcp                                   the connector address the person pastes into claude.ai
 *   /.well-known/oauth-protected-resource/r/<id>/mcp, /.well-known/oauth-authorization-server/r/<id>
 *   /r/<id>/oauth/register | authorize | wait | token
 *   /r/<id>/register, /r/<id>/socket              the Mac
 *
 * Sign-in needs no password: the page shows a short code and the person says yes to the same code in Karto.
 */
import { ACCESS_TTL_MS, CODE_TTL_MS, CONSENT_TTL_MS, MAX_RPC_BYTES, REFRESH_TTL_MS, RELAY_ID, type RelayToMac } from './protocol'

export interface RelayClient { id: string; name: string; redirectUris: string[]; createdAt: number }
export interface RelayConsent { id: string; clientId: string; redirectUri: string; challenge: string; state: string | null; code: string; status: 'pending' | 'approved' | 'denied'; expiresAt: number }
export interface RelayGrant { codeHash: string; clientId: string; redirectUri: string; challenge: string; expiresAt: number }
export interface RelayToken { hash: string; kind: 'access' | 'refresh'; clientId: string; family: string; expiresAt: number; used: boolean }

/** What the relay keeps: hashes of tokens and codes, the registered apps, consents in flight. Never a note. */
export interface RelayStore {
  secretHash(): Promise<string | null>
  setSecretHash(hash: string): Promise<void>
  lastSeen(): Promise<number | null>
  getClient(id: string): Promise<RelayClient | null>
  countClients(): Promise<number>
  putClient(client: RelayClient): Promise<void>
  getConsent(id: string): Promise<RelayConsent | null>
  putConsent(consent: RelayConsent): Promise<void>
  putGrant(grant: RelayGrant): Promise<void>
  takeGrant(codeHash: string): Promise<RelayGrant | null>
  getToken(hash: string): Promise<RelayToken | null>
  putToken(token: RelayToken): Promise<void>
  dropFamily(family: string): Promise<void>
  /** Every app, consent, code and token: "Revoke access" in Karto. */
  clearAuth(): Promise<void>
}

/** The Mac's socket, as the Worker holds it. */
export interface MacLink {
  online(): boolean
  send(message: RelayToMac): void
  call(body: unknown, protocolVersion: string | null): Promise<{ status: number; body: string }>
}

export interface RelayDeps {
  store: RelayStore
  mac: MacLink
  now?: () => number
  /** Registering a Mac: the Worker may refuse an address that registers too often. */
  allowRegister?: (request: Request) => Promise<boolean>
}

const ALLOWED_REDIRECTS = [/^https:\/\/claude\.ai\/api\/mcp\/auth_callback$/, /^https:\/\/claude\.com\/api\/mcp\/auth_callback$/, /^http:\/\/localhost(:\d{1,5})?\/[^\s#]*$/, /^http:\/\/127\.0\.0\.1(:\d{1,5})?\/[^\s#]*$/]
const MAX_CLIENTS = 50

/**
 * karto.my passes the relay's paths here, so Claude shows Karto's icon next to the connector. Sign-in then has to
 * name karto.my, not this server. Any other forwarded host is ignored.
 */
const FRONT_HOST = 'karto.my'

function publicOrigin(request: Request, url: URL): string {
  return request.headers.get('x-forwarded-host') === FRONT_HOST ? `https://${FRONT_HOST}` : url.origin
}

export function allowedRedirect(uri: string): boolean {
  return ALLOWED_REDIRECTS.some((pattern) => pattern.test(uri))
}

export async function handleRelay(request: Request, deps: RelayDeps): Promise<Response> {
  const now = deps.now ?? Date.now
  const url = new URL(request.url)
  const origin = publicOrigin(request, url)
  const parts = url.pathname.split('/').filter((part) => part.length > 0)

  // Discovery: RFC 9728 and RFC 8414, with the path inserted after the well-known part, and the plain forms too.
  if (parts[0] === '.well-known') {
    const id = parts[2] === 'r' ? parts[3] : undefined
    if (!id || !RELAY_ID.test(id)) return json(404, { error: 'not_found' })
    if (parts[1] === 'oauth-protected-resource') return json(200, protectedResource(origin, id))
    if (parts[1] === 'oauth-authorization-server' || parts[1] === 'openid-configuration') return json(200, authorizationServer(origin, id))
    return json(404, { error: 'not_found' })
  }
  if (parts[0] !== 'r' || !parts[1] || !RELAY_ID.test(parts[1])) return json(404, { error: 'not_found' })
  const id = parts[1]
  const rest = parts.slice(2).join('/')
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() })
  if (rest === '.well-known/oauth-protected-resource' || rest === 'mcp/.well-known/oauth-protected-resource') return json(200, protectedResource(origin, id))
  if (rest === '.well-known/oauth-authorization-server' || rest === '.well-known/openid-configuration') return json(200, authorizationServer(origin, id))

  const secretHash = await deps.store.secretHash()

  if (rest === 'register' && request.method === 'POST') {
    if (deps.allowRegister && !(await deps.allowRegister(request))) return json(429, { error: 'Too many registrations from this address. Try again later.' })
    const body = await readJson(request, 4096)
    const given = typeof body?.secret_hash === 'string' && /^[0-9a-f]{64}$/.test(body.secret_hash) ? body.secret_hash : null
    if (!given) return json(400, { error: 'A relay needs a secret hash.' })
    if (secretHash !== null) return secretHash === given ? json(200, { relay: id }) : json(409, { error: 'That relay id is taken.' })
    await deps.store.setSecretHash(given)
    return json(201, { relay: id })
  }
  // Nothing below answers for a relay that no Mac has registered: it does not exist.
  if (secretHash === null) return json(404, { error: 'not_found' })

  if (rest === 'mcp') return mcp(request, deps, origin, id, now)
  if (rest === 'oauth/register' && request.method === 'POST') return registerClient(request, deps, now)
  if (rest === 'oauth/authorize' && request.method === 'GET') return authorize(url, deps, origin, id, now)
  if (rest === 'oauth/wait' && request.method === 'GET') return wait(url, deps, now)
  if (rest === 'oauth/token' && request.method === 'POST') return token(request, deps, origin, id, now)
  return json(404, { error: 'not_found' })
}

/** Checks the Mac's bearer secret for the socket. */
export async function macAllowed(request: Request, store: RelayStore): Promise<boolean> {
  const expected = await store.secretHash()
  const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
  return expected !== null && bearer.length > 0 && safeEqual(await sha256Hex(bearer), expected)
}

/** A Mac message about consent or revocation, applied to the store. Calls are answered by the link itself. */
export async function applyConsentAnswer(store: RelayStore, id: string, approve: boolean, now = Date.now()): Promise<void> {
  const consent = await store.getConsent(id)
  if (!consent || consent.status !== 'pending' || consent.expiresAt < now) return
  await store.putConsent({ ...consent, status: approve ? 'approved' : 'denied' })
}

export function resourceUrl(origin: string, id: string): string {
  return `${origin}/r/${id}/mcp`
}

function protectedResource(origin: string, id: string) {
  return { resource: resourceUrl(origin, id), authorization_servers: [`${origin}/r/${id}`], bearer_methods_supported: ['header'], resource_name: 'Karto' }
}

function authorizationServer(origin: string, id: string) {
  const base = `${origin}/r/${id}`
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['karto'],
  }
}

async function mcp(request: Request, deps: RelayDeps, origin: string, id: string, now: () => number): Promise<Response> {
  const challenge = { 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/r/${id}/mcp"` }
  const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
  if (!bearer) return json(401, { error: 'invalid_token', error_description: 'Sign in to Karto first.' }, challenge)
  const record = await deps.store.getToken(await sha256Hex(bearer))
  if (!record || record.kind !== 'access' || record.expiresAt < now()) {
    return json(401, { error: 'invalid_token', error_description: 'The sign-in ran out or was revoked in Karto.' }, { 'WWW-Authenticate': `${challenge['WWW-Authenticate']}, error="invalid_token"` })
  }
  // Stateless, JSON answers only: no stream to open, no session to end.
  if (request.method !== 'POST') return json(405, { error: 'Karto answers POST only.' }, { Allow: 'POST' })
  const text = await readText(request, MAX_RPC_BYTES)
  if (text === null) return json(413, rpcError(null, -32600, 'The request is too large.'))
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return json(400, rpcError(null, -32700, 'The request is not JSON.'))
  }
  const requestId = isRecord(body) && (typeof body.id === 'string' || typeof body.id === 'number') ? body.id : null
  if (!deps.mac.online()) {
    const seen = await deps.store.lastSeen()
    const since = seen ? ` since ${new Date(seen).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''
    return json(200, rpcError(requestId, -32000, `Karto on the Mac is offline${since}. Open Karto on the Mac, or wake it, and try again.`))
  }
  try {
    const answer = await deps.mac.call(body, request.headers.get('mcp-protocol-version'))
    if (answer.status === 202 || answer.body.length === 0) return new Response(null, { status: answer.status === 200 ? 202 : answer.status, headers: cors() })
    return new Response(answer.body, { status: answer.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors() } })
  } catch (error) {
    return json(200, rpcError(requestId, -32000, error instanceof Error ? error.message : 'Karto on the Mac did not answer.'))
  }
}

async function registerClient(request: Request, deps: RelayDeps, now: () => number): Promise<Response> {
  const body = await readJson(request, 16_384)
  const uris = Array.isArray(body?.redirect_uris) ? body!.redirect_uris.filter((item): item is string => typeof item === 'string') : []
  if (uris.length === 0 || uris.length > 10) return json(400, { error: 'invalid_redirect_uri', error_description: 'Give one to ten redirect URIs.' })
  const refused = uris.find((uri) => !allowedRedirect(uri))
  if (refused) return json(400, { error: 'invalid_redirect_uri', error_description: `${refused} is not a Claude address.` })
  if ((await deps.store.countClients()) >= MAX_CLIENTS) return json(400, { error: 'invalid_client_metadata', error_description: 'Too many apps are registered. Revoke access in Karto to start over.' })
  const name = typeof body?.client_name === 'string' ? body.client_name.slice(0, 80) : 'Claude'
  const client: RelayClient = { id: randomToken(16), name, redirectUris: uris, createdAt: now() }
  await deps.store.putClient(client)
  return json(201, {
    client_id: client.id,
    client_id_issued_at: Math.floor(client.createdAt / 1000),
    client_name: client.name,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  })
}

async function authorize(url: URL, deps: RelayDeps, origin: string, id: string, now: () => number): Promise<Response> {
  const query = url.searchParams
  const client = await deps.store.getClient(query.get('client_id') ?? '')
  const redirectUri = query.get('redirect_uri') ?? ''
  // Without a known app and its own redirect address there is nowhere safe to send an error.
  if (!client || !client.redirectUris.includes(redirectUri)) return page(400, 'This sign-in link is not valid', 'Start again from Claude: add the connector once more.')
  const state = query.get('state')
  const fail = (error: string, description: string): Response => redirect(redirectUri, { error, error_description: description, state })
  if (query.get('response_type') !== 'code') return fail('unsupported_response_type', 'Only code is supported.')
  const challenge = query.get('code_challenge') ?? ''
  if (query.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) return fail('invalid_request', 'PKCE with S256 is required.')
  const resource = query.get('resource')
  if (resource !== null && resource !== resourceUrl(origin, id)) return fail('invalid_target', 'That is not this Karto.')
  if (!deps.mac.online()) return page(503, 'Karto on the Mac is offline', 'Open Karto on your Mac, then try again.')
  const consent: RelayConsent = { id: randomToken(16), clientId: client.id, redirectUri, challenge, state, code: shortCode(), status: 'pending', expiresAt: now() + CONSENT_TTL_MS }
  await deps.store.putConsent(consent)
  deps.mac.send({ type: 'consent', id: consent.id, code: consent.code, client: client.name, at: new Date(now()).toISOString() })
  return consentPage(consent)
}

async function wait(url: URL, deps: RelayDeps, now: () => number): Promise<Response> {
  const consent = await deps.store.getConsent(url.searchParams.get('request') ?? '')
  if (!consent || consent.expiresAt < now()) return json(200, { state: 'expired' })
  if (consent.status === 'pending') return json(200, { state: 'pending' })
  if (consent.status === 'denied') return json(200, { state: 'denied', redirect: withQuery(consent.redirectUri, { error: 'access_denied', error_description: 'Declined in Karto.', state: consent.state }) })
  // Approved: one code, once. The consent is spent so a reload cannot mint a second one.
  const code = randomToken(32)
  await deps.store.putGrant({ codeHash: await sha256Hex(code), clientId: consent.clientId, redirectUri: consent.redirectUri, challenge: consent.challenge, expiresAt: now() + CODE_TTL_MS })
  await deps.store.putConsent({ ...consent, status: 'denied', expiresAt: 0 })
  return json(200, { state: 'approved', redirect: withQuery(consent.redirectUri, { code, state: consent.state }) })
}

async function token(request: Request, deps: RelayDeps, origin: string, id: string, now: () => number): Promise<Response> {
  const text = await readText(request, 16_384)
  const form = new URLSearchParams(text ?? '')
  const grant = form.get('grant_type')
  const clientId = form.get('client_id') ?? ''
  const resource = form.get('resource')
  if (resource !== null && resource !== resourceUrl(origin, id)) return oauthError('invalid_target', 'That is not this Karto.')
  if (grant === 'authorization_code') {
    const stored = await deps.store.takeGrant(await sha256Hex(form.get('code') ?? ''))
    if (!stored || stored.expiresAt < now()) return oauthError('invalid_grant', 'The code ran out or was used.')
    if (stored.clientId !== clientId || stored.redirectUri !== (form.get('redirect_uri') ?? '')) return oauthError('invalid_grant', 'The code was given to another app.')
    if (!safeEqual(await pkceChallenge(form.get('code_verifier') ?? ''), stored.challenge)) return oauthError('invalid_grant', 'The code verifier does not match.')
    return issue(deps, clientId, randomToken(16), now)
  }
  if (grant === 'refresh_token') {
    const hash = await sha256Hex(form.get('refresh_token') ?? '')
    const stored = await deps.store.getToken(hash)
    if (!stored || stored.kind !== 'refresh' || stored.expiresAt < now() || stored.clientId !== clientId) return oauthError('invalid_grant', 'Sign in again.')
    if (stored.used) {
      // A refresh token used twice was copied: the whole sign-in goes.
      await deps.store.dropFamily(stored.family)
      return oauthError('invalid_grant', 'Sign in again.')
    }
    await deps.store.putToken({ ...stored, used: true })
    return issue(deps, clientId, stored.family, now)
  }
  return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.')
}

async function issue(deps: RelayDeps, clientId: string, family: string, now: () => number): Promise<Response> {
  const access = randomToken(32)
  const refresh = randomToken(32)
  await deps.store.putToken({ hash: await sha256Hex(access), kind: 'access', clientId, family, expiresAt: now() + ACCESS_TTL_MS, used: false })
  await deps.store.putToken({ hash: await sha256Hex(refresh), kind: 'refresh', clientId, family, expiresAt: now() + REFRESH_TTL_MS, used: false })
  return json(200, { access_token: access, token_type: 'Bearer', expires_in: Math.floor(ACCESS_TTL_MS / 1000), refresh_token: refresh, scope: 'karto' })
}

function consentPage(consent: RelayConsent): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect Karto</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f4f1;color:#1f1c18;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Inter",sans-serif}
main{max-width:420px;padding:32px;text-align:center}
h1{font-size:22px;margin:0 0 8px}
p{color:#66605a;margin:0 0 20px}
.code{display:inline-block;padding:14px 22px;border-radius:12px;background:#fffdfa;border:1px solid #e6e1da;font:600 30px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:4px}
.state{margin-top:22px;font-size:14px;color:#847c74}
@media (prefers-color-scheme: dark){body{background:#1c1a17;color:#f1ece4}.code{background:#26231f;border-color:#3a352f}p{color:#b3aca2}}
</style></head><body><main>
<h1>Connect Karto</h1>
<p>Karto on your Mac shows the same code. Check that it matches and choose Allow there</p>
<div class="code">${escapeHtml(consent.code)}</div>
<div class="state" id="state">Waiting for Karto on your Mac</div>
</main><script>
const id=${JSON.stringify(consent.id)};
async function poll(){try{const r=await fetch('wait?request='+encodeURIComponent(id),{cache:'no-store'});const a=await r.json();
if(a.redirect){document.getElementById('state').textContent=a.state==='approved'?'Allowed. Going back to Claude':'Declined in Karto';location.replace(a.redirect);return}
if(a.state==='expired'){document.getElementById('state').textContent='This code ran out. Start again from Claude';return}}catch(e){}
setTimeout(poll,1500)}
poll();
</script></body></html>`
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'", 'referrer-policy': 'no-referrer' } })
}

function page(status: number, title: string, text: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f4f1;color:#1f1c18;font:16px/1.5 -apple-system,BlinkMacSystemFont,sans-serif}main{max-width:420px;padding:32px;text-align:center}p{color:#66605a}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></main></body></html>`
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}

/** Eight letters and digits that read aloud without doubt, as ABCD-EFGH. */
export function shortCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const chars = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join('')
  return `${chars.slice(0, 4)}-${chars.slice(4)}`
}

function randomToken(bytes: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}

function base64Url(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function safeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return difference === 0
}

function withQuery(base: string, values: Record<string, string | null>): string {
  const url = new URL(base)
  for (const [key, value] of Object.entries(values)) if (value !== null) url.searchParams.set(key, value)
  return url.toString()
}

function redirect(base: string, values: Record<string, string | null>): Response {
  return new Response(null, { status: 302, headers: { location: withQuery(base, values), 'cache-control': 'no-store' } })
}

function oauthError(error: string, description: string): Response {
  return json(400, { error, error_description: description })
}

function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function cors(): Record<string, string> {
  return { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-expose-headers': 'www-authenticate' }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors(), ...headers } })
}

async function readText(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? '0') > limit) return null
  const text = await request.text()
  return new TextEncoder().encode(text).length > limit ? null : text
}

async function readJson(request: Request, limit: number): Promise<Record<string, any> | null> {
  const text = await readText(request, limit)
  if (text === null) return null
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
