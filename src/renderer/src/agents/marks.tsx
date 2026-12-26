import type { ConnectionKind } from '../../../shared/helpers'

/**
 * These marks are original placeholders. The OpenAI, Anthropic, and xAI
 * logos are not embedded: their brand rules do not clearly allow a third-party
 * app to ship the official artwork. The connection name sits next to the mark.
 */
export function ConnectionMark(props: { kind: ConnectionKind; size?: number }) {
  const size = props.size ?? 16
  if (props.kind === 'claude') return <ClaudeMark size={size} />
  if (props.kind === 'grok') return <GrokMark size={size} />
  return <CodexMark size={size} />
}

function CodexMark(props: { size: number }) {
  return (
    <svg className="connection-mark" width={props.size} height={props.size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="8" cy="8" r="2.1" fill="currentColor" />
    </svg>
  )
}

function ClaudeMark(props: { size: number }) {
  return (
    <svg className="connection-mark" width={props.size} height={props.size} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.6 L8.9 6.2 L13.6 8 L8.9 9.8 L8 14.4 L7.1 9.8 L2.4 8 L7.1 6.2 Z" fill="#c4552a" />
    </svg>
  )
}

function GrokMark(props: { size: number }) {
  return (
    <svg className="connection-mark" width={props.size} height={props.size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.2 10.8 L10.8 5.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}
