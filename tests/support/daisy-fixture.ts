import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** A Daisy library the way session-format.md describes one, with the shapes a real one holds. */
export function writeDaisyLibrary(root: string): void {
  const sessions = join(root, 'Daisy', 'Sessions')
  mkdirSync(sessions, { recursive: true })
  session(sessions, '2026-10-27T05-40-47Z', {
    title: 'Acme kickoff',
    started: '2026-10-27T05:40:47Z',
    duration_sec: '1830',
    daisy_folder: 'acme inc',
    daisy_kind: 'recording',
    daisy_tag: '"Acme Inc"',
    daisy_event_attendees: '["Ann Lee", "Bo Chen"]',
    daisy_event_emails: '["ann@acme.com", "bo@acme.com"]',
  }, '## Summary\n\nKickoff with Acme. Agreed on scope.\n\n### Next actions\n\n- Send the proposal\n\n## Transcript\n\n[00:00] Ann: Hello everyone.\n[00:05] Bo: Let us start.\n', {
    summary: 'Kickoff with Acme, scope agreed, proposal due Friday.',
    sections: [],
    actionItems: ['Send the proposal by Friday', 'Book the follow-up'],
    clientFollowUp: '',
  })
  session(sessions, '2026-10-28T09-00-00Z', {
    title: 'Acme pricing',
    started: '2026-10-28T09:00:00Z',
    duration_sec: '900',
    daisy_folder: 'acme inc',
    daisy_kind: 'recording',
  }, '## Summary\n\nPricing discussion.\n\n## Transcript\n\n[00:00] Pricing talk.\n')
  session(sessions, '2026-10-29T10-00-00Z', {
    title: 'Beta sync',
    started: '2026-10-29T10:00:00Z',
    duration_sec: '600',
    daisy_folder: 'inbox',
    daisy_kind: 'recording',
    daisy_tag: '"ООО Бета"',
  }, '## Transcript\n\n[00:00] Beta things.\n')
  // A screenshot note: the minimal profile, most of a real library.
  session(sessions, '2026-10-30T11-00-00Z', {
    title: 'Screenshot — 2026-10-30 11:00',
    started: '2026-10-30T11:00:00Z',
    duration_sec: '0',
    daisy_kind: 'note',
    daisy_folder: 'inbox',
    daisy_screenshot_note: 'true',
  }, '# Screenshot\n\n![shot](screenshots/001.png)\n')
  // The demo meeting an empty library gets: never shown.
  session(sessions, '2026-10-24T08-00-00Z', { title: 'Welcome to Daisy', started: '2026-10-24T08:00:00Z', duration_sec: '300', daisy_folder: 'inbox', daisy_kind: 'recording', daisy_demo: 'true' }, '## Transcript\n\nDemo.\n')
  // A legacy session with no daisy_kind in the notes project reads as a note.
  session(sessions, '2026-05-16T22-30-00+08-00', { title: 'Old voice note', started: '2026-05-16T14:30:00Z', duration_sec: '40', daisy_folder: 'notes' }, '## Transcript\n\nOld.\n')
  // Being recorded right now.
  session(sessions, '2026-11-02T12-00-00Z', { title: 'Live', started: '2026-11-02T12:00:00Z', duration_sec: '0', daisy_folder: 'acme inc', daisy_kind: 'recording' }, '')
  writeFileSync(join(sessions, '2026-11-02T12-00-00Z', '.recording'), '2026-11-02T12:00:00Z')
  // An iCloud placeholder for a session whose transcript was evicted.
  mkdirSync(join(sessions, '2026-09-01T07-00-00Z'))
  writeFileSync(join(sessions, '2026-09-01T07-00-00Z', '.transcript.md.icloud'), '')
  // Transient folders beside sessions are not sessions.
  mkdirSync(join(sessions, '.daisy-import-1234'))
  writeFileSync(join(sessions, '.daisy-import-1234', 'transcript.md'), '---\ntitle: "half"\n---\n')
}

function session(sessions: string, id: string, fields: Record<string, string>, body: string, summary?: object): void {
  const folder = join(sessions, id)
  mkdirSync(folder, { recursive: true })
  const front = Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n')
  writeFileSync(join(folder, 'transcript.md'), `---\n${front}\n---\n\n${body}`)
  if (summary) writeFileSync(join(folder, 'summary.json'), JSON.stringify(summary))
}

/**
 * The manifest Daisy writes since backlog 41 (LinkedSource.swift `encode`, session-format.md §10), byte
 * shape included: sorted keys, pretty-printed, `parent` present and null, `system` only when true.
 */
export function writeDaisyManifest(folder: string, input: { sourceId: string; projects: Array<{ id: string; key: string; name: string; parent?: string | null; system?: boolean }>; moving?: boolean }): void {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted)
    if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted((value as Record<string, unknown>)[key])]))
    return value
  }
  const manifest = {
    spec: 'linked-source/1',
    source: { id: input.sourceId, app: 'io.mydaisy.Daisy', name: 'Daisy', open_item: 'daisy://session/{id}', open_project: 'daisy://project/{id}' },
    items: [{
      type: 'meeting',
      files: ['Sessions/*/transcript.md'],
      id: 'dirname',
      fields: { title: 'title', date: 'started', duration_sec: 'duration_sec', project: 'daisy_folder', company: 'daisy_tag', people: 'daisy_event_attendees', emails: 'daisy_event_emails' },
      summary: [{ json: 'summary.json', pointer: '/summary' }, { heading: '## Summary' }],
      actions: { json: 'summary.json', pointer: '/actionItems' },
      text: { after_heading: '## Transcript' },
      busy_if_exists: '.recording',
      type_rules: [
        { if: { daisy_demo: 'true' }, type: 'hidden' },
        { if: { daisy_screenshot_note: 'true' }, type: 'note' },
        { if: { daisy_kind: 'note' }, type: 'note' },
        { if: { daisy_kind: 'rehearsal' }, type: 'hidden' },
        { if: { daisy_kind: 'recording' }, type: 'meeting' },
        { if: { daisy_folder: 'notes' }, type: 'note' },
      ],
    }],
    projects: [
      { id: 'inbox', key: 'inbox', name: 'Inbox', parent: null, system: true },
      { id: 'notes', key: 'notes', name: 'Notes', parent: null, system: true },
      ...input.projects.map((project) => ({ id: project.id, key: project.key, name: project.name, parent: project.parent ?? null, ...(project.system ? { system: true } : {}) })),
    ],
    state: { moving: input.moving === true },
  }
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, '.linked-source.json'), JSON.stringify(sorted(manifest), null, 2))
}

/** The same meetings as a source that writes its own manifest, with stable project ids. */
export function writeManifest(root: string, extra: Partial<{ projects: unknown[]; moving: boolean }> = {}): void {
  writeFileSync(join(root, 'Daisy', '.linked-source.json'), JSON.stringify({
    spec: 'linked-source/1',
    source: { id: 'daisy-lib-1', app: 'io.mydaisy.Daisy', name: 'Daisy', open_item: 'daisy://session/{id}' },
    items: [{
      type: 'meeting',
      files: ['Sessions/*/transcript.md'],
      id: 'dirname',
      fields: { title: 'title', date: 'started', duration_sec: 'duration_sec', project: 'daisy_folder', company: 'daisy_tag', people: 'daisy_event_attendees', emails: 'daisy_event_emails' },
      summary: [{ json: 'summary.json', pointer: '/summary' }, { heading: '## Summary' }],
      actions: { json: 'summary.json', pointer: '/actionItems' },
      text: { after_heading: '## Transcript' },
      busy_if_exists: '.recording',
      type_rules: [
        { if: { daisy_demo: 'true' }, type: 'hidden' },
        { if: { daisy_screenshot_note: 'true' }, type: 'note' },
        { if: { daisy_kind: 'note' }, type: 'note' },
        { if: { daisy_folder: 'notes' }, type: 'note' },
      ],
    }],
    projects: extra.projects ?? [
      { id: 'p-acme', key: 'acme inc', name: 'Acme Inc', parent: null },
      { id: 'inbox', key: 'inbox', name: 'Inbox', system: true },
      { id: 'notes', key: 'notes', name: 'Notes', system: true },
    ],
    state: { moving: extra.moving ?? false },
  }, null, 2))
}
