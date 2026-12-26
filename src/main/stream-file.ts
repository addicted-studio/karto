import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'

/** A sound or a film, whole or the part a player asks for: without parts it cannot be moved along. */
export function streamFile(absolute: string, mime: string, range: string | null): Response {
  const size = statSync(absolute).size
  const headers: Record<string, string> = { 'content-type': mime, 'accept-ranges': 'bytes' }
  const asked = /^bytes=(\d*)-(\d*)$/.exec(range?.trim() ?? '')
  let from = 0
  let to = size - 1
  if (asked && (asked[1] || asked[2])) {
    // `bytes=-500` is the last 500 bytes.
    from = asked[1] ? Number(asked[1]) : Math.max(0, size - Number(asked[2]))
    to = asked[1] && asked[2] ? Math.min(Number(asked[2]), size - 1) : size - 1
    if (from > to) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } })
    headers['content-range'] = `bytes ${from}-${to}/${size}`
  }
  headers['content-length'] = String(to - from + 1)
  const body = size === 0 ? null : Readable.toWeb(createReadStream(absolute, { start: from, end: to })) as ReadableStream
  return new Response(body, { status: headers['content-range'] ? 206 : 200, headers })
}
