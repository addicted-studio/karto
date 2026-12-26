import Ajv, { type ErrorObject } from 'ajv'
import requestSchema from '../../../schemas/codex-json/ClientRequest.json'
import notificationSchema from '../../../schemas/codex-json/ClientNotification.json'

const ajv = new Ajv({
  allErrors: true,
  strict: false,
  validateSchema: false,
  logger: false,
})

const request = requestSchema as { oneOf?: Array<{ properties?: { method?: { enum?: string[] }; params?: object } }> }
ajv.addSchema(requestSchema, 'ClientRequest')
const validateRequest = ajv.compile(requestSchema)
const validateNotification = ajv.compile(notificationSchema)
const paramsValidator = new Map<string, ReturnType<typeof ajv.compile>>()

for (const [index, branch] of (request.oneOf ?? []).entries()) {
  const method = branch.properties?.method?.enum?.[0]
  if (typeof method !== 'string' || !branch.properties?.params) continue
  paramsValidator.set(method, ajv.compile({ $ref: `ClientRequest#/oneOf/${index}/properties/params` }))
}

export function validateClientMessage(message: unknown): { ok: boolean; errors: string } {
  const method = message && typeof message === 'object' && 'method' in message && typeof message.method === 'string' ? message.method : ''
  if (method === 'initialized') {
    const ok = validateNotification(message)
    return { ok: Boolean(ok), errors: ok ? '' : describe(validateNotification.errors) }
  }
  const ok = validateRequest(message)
  if (ok) return { ok: true, errors: '' }
  const paramsCheck = paramsValidator.get(method)
  const params = message && typeof message === 'object' && 'params' in message ? message.params : undefined
  if (paramsCheck && params !== undefined && !paramsCheck(params)) {
    return { ok: false, errors: describe(paramsCheck.errors) }
  }
  return { ok: false, errors: describe(validateRequest.errors) }
}

function describe(errors: ErrorObject[] | null | undefined): string {
  const lines: string[] = []
  for (const error of errors ?? []) {
    const path = error.instancePath || '/'
    const line = `${path} ${error.message ?? 'is invalid'}`
    if (!lines.includes(line)) lines.push(line)
    if (lines.length === 6) break
  }
  return lines.join('; ') || 'request did not match the generated Codex JSON schema'
}
