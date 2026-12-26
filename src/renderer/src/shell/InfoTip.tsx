/** An "i" in a circle: the one place an explanation lives. It shows on hover and on keyboard focus. */
export function InfoTip(props: { text: string }) {
  return (
    <span className="info-tip" tabIndex={0} role="note" aria-label={props.text} data-tip={props.text} data-testid="info-tip">
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
        <circle cx="7" cy="7" r="5.8" />
        <path d="M7 6.3v3.6" />
        <circle cx="7" cy="4.3" r="0.5" fill="currentColor" stroke="none" />
      </svg>
    </span>
  )
}
