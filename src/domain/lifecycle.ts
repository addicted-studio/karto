export type CloseReason = 'window' | 'quit'
export type CloseChoice = 'keep' | 'quit' | 'cancel'

export interface ActiveWork {
  runId: string
  helperName: string
  taskTitle: string
}

export interface ClosePromptChoice {
  id: CloseChoice
  label: string
  primary: boolean
}

export interface ClosePromptBody {
  reason: CloseReason
  helperName: string
  taskTitle: string
  title: string
  message: string
  detail: string
  choices: ClosePromptChoice[]
}

export function closePrompt(reason: CloseReason, work: ActiveWork): ClosePromptBody {
  const message = `${work.helperName} is still working on “${work.taskTitle}”`
  if (reason === 'quit') {
    return {
      reason,
      helperName: work.helperName,
      taskTitle: work.taskTitle,
      title: 'Quit Karto?',
      message,
      detail: 'Quitting stops that work. The task will not be marked Done, and Karto will not start it again when you reopen the app',
      choices: [
        { id: 'quit', label: 'Quit and stop', primary: true },
        { id: 'cancel', label: 'Keep Karto open', primary: false },
      ],
    }
  }
  return {
    reason,
    helperName: work.helperName,
    taskTitle: work.taskTitle,
    title: 'Close the window?',
    message,
    detail: 'Closing the window can leave the agent running. Quitting stops the work and does not mark the task Done. Karto cannot resume that process later',
    choices: [
      { id: 'keep', label: 'Close and keep running', primary: true },
      { id: 'quit', label: 'Quit and stop', primary: false },
      { id: 'cancel', label: 'Cancel', primary: false },
    ],
  }
}
