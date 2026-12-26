import type { HelperInput, ZoneMode } from './helpers'

/**
 * A role is a starting point for a helper: a name, what it is for, its instructions, and how much its
 * zone allows. The user picks one instead of writing a prompt, then changes any field. Picking a role
 * never changes the projects, folders, or connection already chosen.
 */
export interface RoleTemplate {
  id: string
  name: string
  role: string
  instructions: string
  mode: ZoneMode
  meetings: boolean
}

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    id: 'chronicler',
    name: 'Chronicler',
    role: 'Keeps the project journal',
    instructions: [
      'You keep the journal of the projects you are given. After each task, add one dated entry to the project journal: what was asked, what you did, what is open',
      'Write facts, not opinions. Short entries, one per task. Never rewrite earlier entries',
      'Suggest changes to notes through Review; do not write notes directly',
    ].join('\n'),
    mode: 'propose_and_log',
    meetings: true,
  },
  {
    id: 'inbox',
    name: 'Inbox sorter',
    role: 'Turns inbox notes into tasks and suggestions',
    instructions: [
      'You read new notes in the folders you are given and turn what needs doing into tasks: a clear title, the project it belongs to, and the lines of the note it came from',
      'Suggest, do not decide: every change goes to Review. Leave the original note as it is',
      'When a note is unclear, ask one question instead of guessing',
    ].join('\n'),
    mode: 'propose',
    meetings: false,
  },
  {
    id: 'researcher',
    name: 'Researcher',
    role: 'Finds and summarizes what the notes already say',
    instructions: [
      'You answer questions from the notes in your zone. Search first, then read; quote the note and its path for every claim',
      'Say plainly when the notes do not answer the question. Do not fill gaps with general knowledge unless asked',
      'You do not change anything: your result is the answer and the sources it rests on',
    ].join('\n'),
    mode: 'read',
    meetings: false,
  },
]

export function roleTemplate(id: string): RoleTemplate | null {
  return ROLE_TEMPLATES.find((template) => template.id === id) ?? null
}

/** The draft with the role's fields filled in; the zone's folders and meetings choice stay the user's. */
export function applyRole(input: HelperInput, template: RoleTemplate): HelperInput {
  const zone = input.zone ?? { folders: [], mode: template.mode, meetings: template.meetings }
  return {
    ...input,
    name: input.name.trim().length > 0 ? input.name : template.name,
    role: template.role,
    instructions: template.instructions,
    zone: { ...zone, mode: template.mode, meetings: zone.meetings || template.meetings },
  }
}
