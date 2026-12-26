import type { ActivityCard } from '../../../shared/runs'
import { ConnectionMark } from './marks'
import { MachinePanel } from './MachinePanel'
import { PocketPanel } from './PocketPanel'

export function ActivityPanel(props: { cards: ActivityCard[]; hasHelpers: boolean; vaultPath: string | null; onOpenNote: (relativePath: string) => void }) {
  return (
    <aside data-region="activity" className="activity">
      <PocketPanel vaultPath={props.vaultPath} onOpenNote={props.onOpenNote} />
      <MachinePanel />
      {props.hasHelpers ? <h2 className="activity-title">Agent activity</h2> : null}
      {props.hasHelpers ? (
        <ul className="activity-list">
          {props.cards.map((card) => (
            <li key={card.helperId} className="activity-card" data-testid="activity-card" data-helper={card.name} data-tone={card.tone}>
              <div className="activity-card-top">
                <ConnectionMark kind={card.connection} size={18} />
                <span className="activity-name">{card.name}</span>
                <span className={`pill activity-pill pill-${pillTone(card.tone)}`} data-testid="activity-status">{card.label}</span>
              </div>
              <p className="activity-task">{card.taskTitle ?? 'No active task'}</p>
              {card.detail ? <p className="activity-detail">{card.detail}</p> : null}
              <div
                className="activity-track"
                data-indeterminate={card.indeterminate ? 'true' : 'false'}
                aria-hidden={card.tone === 'idle' || card.tone === 'unknown' ? true : undefined}
              >
                <span style={{ width: trackWidth(card) }} />
                {(card.tone === 'working' || card.tone === 'waiting') && !card.unobserved ? (
                  <span className="activity-track-logo" style={{ left: trackWidth(card) }}>
                    <ConnectionMark kind={card.connection} size={14} />
                  </span>
                ) : null}
              </div>
              {card.stepText && card.tone !== 'idle' ? <p className="activity-step">{card.stepText}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </aside>
  )
}

/** The colour of a state's pill, the same wherever an agent's state is named. */
export function pillTone(tone: ActivityCard['tone']): string {
  if (tone === 'working') return 'info'
  if (tone === 'waiting') return 'warn'
  if (tone === 'unknown') return 'danger'
  return 'neutral'
}

function trackWidth(card: ActivityCard): string {
  if (card.unobserved || (card.tone !== 'working' && card.tone !== 'waiting')) return '0%'
  if (card.indeterminate || card.stepsTotal === 0) return '35%'
  return `${Math.round((card.stepsDone / card.stepsTotal) * 100)}%`
}
