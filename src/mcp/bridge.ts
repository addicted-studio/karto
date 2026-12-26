/**
 * The stdio side of Karto's MCP server, as a client config runs it: a POSIX shell loop that posts each
 * JSON-RPC line to Karto over 127.0.0.1 with curl and prints the answer. It needs no Node and no binary
 * of its own, so it works on a clean Mac; Daisy uses the same shape. It reads the port and token from
 * Karto's endpoint file for every message, so a Karto restart on a new port needs no new config.
 *
 * Arguments: $1 the connection id, $2 the endpoint file. When Karto is not running, the bridge waits up
 * to 10 seconds, then answers that request with a JSON-RPC error and keeps reading, so the client stays
 * connected and the next call works once Karto is open.
 */
export const BRIDGE_SCRIPT = `conn=$1
endpoint=$2
while IFS= read -r line || [ -n "$line" ]; do
  [ -n "$line" ] || continue
  tries=0
  rc=7
  out=
  while :; do
    port=
    token=
    if [ -r "$endpoint" ]; then read -r port token < "$endpoint"; fi
    if [ -n "$port" ] && [ -n "$token" ]; then
      out=$(printf '%s' "$line" | /usr/bin/curl -q -s --noproxy '*' --max-time 120 -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -H "Authorization: Bearer $token" -H "X-Karto-Connection: $conn" -H 'Expect:' --data-binary @- "http://127.0.0.1:$port/mcp")
      rc=$?
      [ "$rc" -eq 7 ] || break
    fi
    tries=$((tries + 1))
    [ "$tries" -lt 20 ] || break
    /bin/sleep 0.5
  done
  if [ "$rc" -eq 0 ]; then
    [ -z "$out" ] || printf '%s\\n' "$out"
    continue
  fi
  id=$(printf '%s' "$line" | /usr/bin/sed -nE 's/.*"id"[[:space:]]*:[[:space:]]*("[^"]*"|-?[0-9]+).*/\\1/p')
  [ -n "$id" ] || continue
  if [ "$rc" -eq 7 ]; then msg='Karto is not running. Open Karto and try again.'; else msg="Karto did not answer (curl exit $rc)."; fi
  printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32000,"message":"%s"}}\\n' "$id" "$msg"
done`

/** The name of Karto's entry in every client config. Connect adds exactly this one entry. */
export const SERVER_NAME = 'karto'
/**
 * Entries made under Karto's earlier names. Connect replaces one only when it carries Karto's connection,
 * so a server of another app under the same name (Bloom is now Daisy's) is never touched.
 */
export const LEGACY_SERVER_NAMES = ['bloom', 'flow'] as const

export interface StdioCommand {
  command: string
  args: string[]
}

export function bridgeCommand(connectionId: string, endpointFile: string): StdioCommand {
  return { command: '/bin/sh', args: ['-c', BRIDGE_SCRIPT, 'karto-mcp', connectionId, endpointFile] }
}

/** The JSON a client config holds for Karto (Claude Desktop, Cursor, Gemini, and most others). */
export function jsonEntry(connectionId: string, endpointFile: string): StdioCommand {
  return bridgeCommand(connectionId, endpointFile)
}

/** A shell command line, for showing and copying; each argument single-quoted. */
export function shellLine(parts: readonly string[]): string {
  return parts.map((part) => (/^[A-Za-z0-9_./:=@-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`)).join(' ')
}
