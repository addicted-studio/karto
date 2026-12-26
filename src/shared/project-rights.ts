/** What agents may do in one project. By default they change notes at once, the earlier version kept, and finished tasks wait for the user. */
export type ProjectRight = 'read' | 'suggest' | 'notes' | 'own'

export const DEFAULT_RIGHT: ProjectRight = 'notes'

export const PROJECT_RIGHTS: readonly { id: ProjectRight; label: string; hint: string }[] = [
  { id: 'read', label: 'Only read', hint: 'Agents read the notes and tasks and change nothing here' },
  { id: 'suggest', label: 'Suggest changes to notes', hint: 'Changes to notes wait for you on Home, finished tasks in Review' },
  { id: 'notes', label: 'Change notes, I check tasks', hint: 'Agents change notes at once; every earlier version is kept with who made it, and any can be brought back. Finished tasks wait for you in Review' },
  { id: 'own', label: 'Work on their own', hint: 'Changes to this project’s notes are made at once and finished tasks go to Done. Nothing waits for you' },
]

export function isProjectRight(value: unknown): value is ProjectRight {
  return value === 'read' || value === 'suggest' || value === 'notes' || value === 'own'
}
