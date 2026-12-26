import type { ReactNode } from 'react'

export function SideBySide(props: {
  testId: string
  message: string
  leftLabel: string
  rightLabel: string
  left: string
  right: string
  leftTestId?: string
  rightTestId?: string
  children?: ReactNode
}) {
  return (
    <section className="compare" data-testid={props.testId}>
      <p>{props.message}</p>
      <div className="compare-grid">
        <div>
          <h2>{props.leftLabel}</h2>
          <pre className="note-source" data-testid={props.leftTestId}>{props.left}</pre>
        </div>
        <div>
          <h2>{props.rightLabel}</h2>
          <pre className="note-source" data-testid={props.rightTestId}>{props.right}</pre>
        </div>
      </div>
      {props.children}
    </section>
  )
}
