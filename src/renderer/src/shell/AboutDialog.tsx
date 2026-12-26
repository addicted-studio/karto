import { Dialog } from '../tasks/widgets'

export function AboutDialog(props: {
  versions: { app: string; electron: string; node: string } | null
  onClose: () => void
}) {
  return (
    <Dialog title="About Karto" testId="about-dialog" onClose={props.onClose}>
      <p>Karto keeps notes, tasks, and one Codex agent in a folder on this computer</p>
      <dl className="versions">
        <dt>Version</dt>
        <dd data-testid="about-version">{props.versions?.app ?? '0.1.0'}</dd>
        <dt>Electron</dt>
        <dd>{props.versions?.electron || 'unavailable'}</dd>
        <dt>Node</dt>
        <dd>{props.versions?.node || 'unavailable'}</dd>
      </dl>
      <p className="muted">Nothing is uploaded. An agent’s changes wait in Review until you accept them</p>
      <div className="button-row">
        <button type="button" className="button-primary" onClick={props.onClose}>Close</button>
      </div>
    </Dialog>
  )
}
