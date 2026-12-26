import { describe, expect, it } from 'vitest'
import { closePrompt } from '../src/domain/lifecycle'

describe('quit and close', () => {
  const work = { runId: 'run-1', helperName: 'Ada', taskTitle: 'Research market opportunities' }

  it('offers to keep a helper running when the window closes', () => {
    const prompt = closePrompt('window', work)
    expect(prompt.choices.map((choice) => choice.id)).toEqual(['keep', 'quit', 'cancel'])
    expect(prompt.detail).toContain('leave the agent running')
    expect(prompt.detail).toContain('does not mark the task Done')
  })

  it('does not offer to keep running when quitting', () => {
    const prompt = closePrompt('quit', work)
    expect(prompt.choices.map((choice) => choice.id)).toEqual(['quit', 'cancel'])
    expect(prompt.message).toContain('Ada')
    expect(prompt.detail).toContain('will not be marked Done')
    expect(prompt.detail).toContain('will not start it again')
  })
})
