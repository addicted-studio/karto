import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Ajv from 'ajv'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const requestSchema = JSON.parse(readFileSync(join(root, 'schemas/codex-json/ClientRequest.json'), 'utf8'))
const notificationSchema = JSON.parse(readFileSync(join(root, 'schemas/codex-json/ClientNotification.json'), 'utf8'))

const ajv = new Ajv({
  allErrors: true,
  strict: false,
  validateSchema: false,
  logger: false,
})
ajv.addSchema(requestSchema, 'ClientRequest')
const validateRequest = ajv.compile(requestSchema)
const validateNotification = ajv.compile(notificationSchema)

const paramsValidator = new Map()
for (const [index, branch] of (requestSchema.oneOf ?? []).entries()) {
  const method = branch.properties?.method?.enum?.[0]
  if (typeof method !== 'string' || !branch.properties?.params) continue
  paramsValidator.set(method, ajv.compile({ $ref: `ClientRequest#/oneOf/${index}/properties/params` }))
}

export function validateClientMessage(message) {
  const method = typeof message?.method === 'string' ? message.method : ''
  if (method === 'initialized') {
    const ok = validateNotification(message)
    return { ok, errors: ok ? '' : describe(validateNotification.errors) }
  }
  const ok = validateRequest(message)
  if (ok) return { ok: true, errors: '' }
  const paramsCheck = paramsValidator.get(method)
  if (paramsCheck && message.params !== undefined && !paramsCheck(message.params)) {
    return { ok: false, errors: describe(paramsCheck.errors) }
  }
  return { ok: false, errors: describe(validateRequest.errors) }
}

function describe(errors) {
  const lines = []
  for (const error of errors ?? []) {
    const path = error.instancePath || '/'
    const line = `${path} ${error.message ?? 'is invalid'}`
    if (!lines.includes(line)) lines.push(line)
    if (lines.length === 6) break
  }
  return lines.join('; ') || 'request did not match the generated Codex JSON schema'
}
