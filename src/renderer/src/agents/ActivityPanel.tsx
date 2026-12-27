import type { ActivityCard } from '../../../shared/runs'
import { ConnectionMark } from './marks'
import { MachinePanel } from './MachinePanel'
import { PocketPanel } from './PocketPanel'
import { useSideBlock } from '../shell/side-blocks'

export function ActivityPanel(props: { cards: ActivityCard[]; vaultPath: string | null; onOpenNote: (relativePath: string) => void }) {
  // An agent with nothing to do has nothing to say here: only work, a question or a stop is shown.
  const macShown = useSideBlock('mac')
  const agentsShown = useSideBlock('agents')
  const shown = agentsShown ? props.cards.filter((card) => card.tone !== 'idle' || card.detail !== null) : []
  return (
    <aside data-region="activity" className="activity">
      <PocketPanel vaultPath={props.vaultPath} onOpenNote={props.onOpenNote} />
      {macShown ? <MachinePanel /> : null}
      {shown.length > 0 ? <h2 className="activity-title">Agents at work</h2> : null}
      {shown.length > 0 ? (
        <ul className="activity-list">
          {shown.map((card) => (
            <li key={card.helperId} className="activity-card" data-testid="activity-card" data-helper={card.name} data-tone={card.tone}>
              <div className="activity-card-top">
                <ConnectionMark kind={card.connection} size={18} />
                <span className="activity-name">{card.name}</span>
                <span className="activity-state" data-testid="activity-status">{card.tone === 'idle' ? 'Stopped' : card.label}</span>
              </div>
              {card.taskTitle ? <p className="activity-task">{card.taskTitle}</p> : null}
              {card.stepsTotal > 0 && !card.unobserved ? <p className="activity-step">Step {Math.min(card.stepsDone + 1, card.stepsTotal)} of {card.stepsTotal}{card.stepText ? `: ${card.stepText}` : ''}</p> : null}
              {card.detail ? <p className="activity-detail">{card.detail}</p> : null}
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
