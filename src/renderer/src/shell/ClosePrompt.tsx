import type { CloseChoice, ClosePrompt } from '../../../shared/ipc'

export function ClosePromptDialog(props: { prompt: ClosePrompt; onChoose: (choice: CloseChoice) => void }) {
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-label={props.prompt.title} data-testid="close-prompt" data-reason={props.prompt.reason}>
        <h2>{props.prompt.title}</h2>
        <p>{props.prompt.message}</p>
        <p className="muted">{props.prompt.detail}</p>
        <div className="button-row">
          {props.prompt.choices.map((choice) => (
            <button
              key={choice.id}
              type="button"
              className={choice.primary ? 'button-primary' : 'button-secondary'}
              data-testid={`close-${choice.id}`}
              onClick={() => props.onChoose(choice.id)}
            >
              {choice.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
