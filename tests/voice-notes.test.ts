import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadWorkspace } from '../src/domain/workspace'
import { isVoiceNote, itemText } from '../src/sources/scan'
import { importVoiceNotes, readImports, voiceNotePath, voiceNoteText } from '../src/sources/voice-notes'
import { writeDaisyLibrary } from './support/daisy-fixture'
import { writeVault } from './support/fixture-vault'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setup(): { vault: string; support: string; sessions: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-voice-'))
  roots.push(root)
  const vault = join(root, 'vault')
  writeVault(vault)
  writeDaisyLibrary(vault)
  return { vault, support: join(root, 'support'), sessions: join(vault, 'Daisy', 'Sessions') }
}

function session(sessions: string, id: string, fields: Record<string, string>, body: string, summary?: object): void {
  const folder = join(sessions, id)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'transcript.md'), `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n\n${body}`)
  if (summary) writeFileSync(join(folder, 'summary.json'), JSON.stringify(summary))
}

const NOW = new Date('2026-11-07T12:00:00Z')
const read = (vault: string) => (source: Parameters<typeof itemText>[2] extends infer M ? { manifest: M } : never, item: Parameters<typeof itemText>[1]) => itemText(vault, item, source.manifest)

describe('voice notes from a linked source', () => {
  it('tells a voice note from the other kinds of note by Daisy’s rule, or by the flag', () => {
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '42' })).toBe(true)
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '0' })).toBe(false)
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '42', daisy_screenshot_note: 'true' })).toBe(false)
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '42', daisy_text_note: 'true' })).toBe(false)
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '42', daisy_document_note: 'true' })).toBe(false)
    expect(isVoiceNote({ daisy_kind: 'recording', duration_sec: '42' })).toBe(false)
    expect(isVoiceNote({ daisy_voice_note: 'true', daisy_kind: 'note' })).toBe(true)
    expect(isVoiceNote({ daisy_voice_note: 'true', daisy_kind: 'recording', duration_sec: '42' })).toBe(false)
    // Before the key: a session in the notes project with a length is a voice note; a phone never makes one.
    expect(isVoiceNote({ daisy_folder: 'notes', duration_sec: '40' })).toBe(true)
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '42', daisy_origin: 'iphone' })).toBe(false)
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '42', daisy_origin: 'mac', daisy_system_audio_status: 'off' })).toBe(true)
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '42', daisy_system_audio_status: 'captured' })).toBe(false)
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '42', daisy_source_meeting: '2026-11-07T08-00-00Z' })).toBe(false)
    expect(isVoiceNote({ daisy_kind: 'note', duration_sec: '42' }, false)).toBe(false)
  })

  it('writes a new voice note to the inbox once, makes a task of one with actions, and leaves the rest alone', () => {
    const s = setup()
    session(s.sessions, '2026-11-07T08-10-00Z', { title: 'Idea for the landing page', started: '2026-11-07T08:10:00Z', duration_sec: '35', daisy_kind: 'note', daisy_folder: 'inbox', daisy_system_audio_status: 'off' },
      '## Summary\n\nA shorter headline.\n\n## Transcript\n\n[00:00] Me: The landing page needs a shorter headline, something about less noise.\n',
      { summary: 'The landing page needs a shorter headline: less noise, more signal.', sections: [], actionItems: [], clientFollowUp: '' })
    session(s.sessions, '2026-11-07T09-00-00Z', { title: 'Call the bank', started: '2026-11-07T09:00:00Z', duration_sec: '12', daisy_kind: 'note', daisy_folder: 'inbox' },
      '## Transcript\n\n[00:00] Me: Call the bank on Monday about the card.\n',
      { summary: 'Call the bank on Monday about the card.', sections: [], actionItems: ['Call the bank on Monday'], clientFollowUp: '' })
    // In a project: the project's meetings list has it, the inbox does not. In the notes project: taken, with the key Daisy now writes.
    session(s.sessions, '2026-11-07T10-00-00Z', { title: 'Acme thought', started: '2026-11-07T10:00:00Z', duration_sec: '20', daisy_kind: 'note', daisy_folder: 'acme inc' }, '## Transcript\n\nAcme.\n')
    session(s.sessions, '2026-11-07T10-30-00Z', { title: 'Notes thought', started: '2026-11-07T10:30:00Z', duration_sec: '20', daisy_kind: 'note', daisy_voice_note: 'true', daisy_folder: 'notes' }, '## Transcript\n\n**[0:00 · Me]** In the notes project.\n', { summary: 'A thought kept in notes.', sections: [], actionItems: [], clientFollowUp: '' })
    // Old: the first pass marks it seen and takes nothing.
    session(s.sessions, '2026-10-01T10-00-00Z', { title: 'Old thought', started: '2026-10-01T10:00:00Z', duration_sec: '20', daisy_kind: 'note', daisy_folder: 'inbox' }, '## Transcript\n\nOld.\n')
    // Still recording: waits.
    session(s.sessions, '2026-11-06T11-00-00Z', { title: 'Live thought', started: '2026-11-06T11:00:00Z', duration_sec: '5', daisy_kind: 'note', daisy_folder: 'inbox' }, '## Transcript\n\n**[0:00 · Me]** Live.\n')
    writeFileSync(join(s.sessions, '2026-11-06T11-00-00Z', '.recording'), '2026-11-06T11:00:00Z')
    // Fresh and without a summary: waits for one.
    session(s.sessions, '2026-11-07T11-00-00Z', { title: 'Fresh thought', started: '2026-11-07T11:00:00Z', duration_sec: '9', daisy_kind: 'note', daisy_folder: 'inbox' }, '## Transcript\n\nFresh.\n')
    const first = importVoiceNotes(s.vault, s.support, read(s.vault), NOW)
    expect(first.message).toBeNull()
    expect(first.notes).toHaveLength(2)
    expect(first.tasks).toHaveLength(1)
    expect(readFileSync(join(s.vault, first.notes.find((path) => path.includes('Notes thought'))!), 'utf8')).toContain('# Notes thought\n\nA thought kept in notes.\n\n## Transcript\n\n**[0:00 · Me]** In the notes project.')
    const noteFile = first.notes.find((path) => path.includes('Idea'))!
    expect(noteFile).toMatch(/^inbox\/2026-11-07 \d\d-10 Idea for the landing page\.md$/)
    const note = readFileSync(join(s.vault, noteFile), 'utf8')
    expect(note).toContain('type: inbox\ndate: 2026-11-07\nsource: daisy\nsource_item: 2026-11-07T08-10-00Z\ntags: [voice]')
    expect(note).toContain('# Idea for the landing page\n\nThe landing page needs a shorter headline: less noise, more signal.\n\n## Transcript\n\n[00:00] Me: The landing page')
    expect(note).not.toContain('Open in')
    const tasks = loadWorkspace({ vaultRoot: s.vault, supportDirectory: s.support }).tasks
    const task = tasks.find((entry) => entry.title === 'Call the bank')
    expect(task?.inbox).toBe(true)
    const taskText = readFileSync(join(s.vault, task!.path), 'utf8')
    expect(taskText).toContain('- [ ] Call the bank on Monday')
    expect(taskText).toMatch(/sources:\n\s+- kind: meeting\n\s+source_id: .+\n\s+item_id: "?2026-11-07T09-00-00Z"?\n\s+title: "?Call the bank"?/)
    const imports = readImports(s.vault)
    expect(imports.items.map((item) => `${item.itemId}:${item.path ? 'taken' : 'seen'}`).sort()).toEqual(['2026-05-16T22-30-00+08-00:seen', '2026-10-01T10-00-00Z:seen', '2026-11-07T08-10-00Z:taken', '2026-11-07T09-00-00Z:taken', '2026-11-07T10-30-00Z:taken'])
    expect(readdirSync(join(s.vault, 'inbox'))).toHaveLength(2)

    // A second pass adds nothing; the note deleted by hand does not come back.
    unlinkSync(join(s.vault, noteFile))
    const second = importVoiceNotes(s.vault, s.support, read(s.vault), NOW)
    expect(second.notes).toEqual([])
    expect(second.tasks).toEqual([])
    expect(existsSync(join(s.vault, noteFile))).toBe(false)

    // The recording finished: taken on the next pass, with its transcript as the text when there is no summary, stamps off.
    unlinkSync(join(s.sessions, '2026-11-06T11-00-00Z', '.recording'))
    const third = importVoiceNotes(s.vault, s.support, read(s.vault), NOW)
    expect(third.notes).toHaveLength(1)
    expect(readFileSync(join(s.vault, third.notes[0]!), 'utf8')).toContain('# Live thought\n\nLive.\n')
    // The fresh note: its summary arrives and it comes with it; without one it would have come after the grace.
    session(s.sessions, '2026-11-07T11-00-00Z', { title: 'Fresh thought', started: '2026-11-07T11:00:00Z', duration_sec: '9', daisy_kind: 'note', daisy_folder: 'inbox' }, '## Transcript\n\nFresh.\n', { summary: 'Fresh, summarised.', sections: [], actionItems: [], clientFollowUp: '' })
    const fourth = importVoiceNotes(s.vault, s.support, read(s.vault), NOW)
    expect(fourth.notes).toHaveLength(1)
    expect(readFileSync(join(s.vault, fourth.notes[0]!), 'utf8')).toContain('Fresh, summarised.')
    const later = new Date(NOW.getTime() + 13 * 60 * 60 * 1000)
    session(s.sessions, '2026-11-07T11-30-00Z', { title: 'Quiet thought', started: '2026-11-07T11:30:00Z', duration_sec: '9', daisy_kind: 'note', daisy_folder: 'inbox' }, '## Transcript\n\nQuiet.\n')
    expect(importVoiceNotes(s.vault, s.support, read(s.vault), NOW).notes).toHaveLength(0)
    expect(importVoiceNotes(s.vault, s.support, read(s.vault), later).notes).toHaveLength(1)
    // Daisy's folder was never written to.
    expect(readdirSync(join(s.sessions, '2026-11-07T08-10-00Z')).sort()).toEqual(['summary.json', 'transcript.md'])
  })

  it('names the file by the note’s own moment and links back when the source gives a URL', () => {
    const item = { id: 'x', type: 'note' as const, title: 'A thought: about "quotes"/slashes', date: '2026-11-07T08:10:00Z', durationSec: 10, projectKey: null, company: null, people: [], emails: [], path: 'Daisy/Sessions/x/transcript.md', busy: false, unavailable: false, summary: 'Short.', actions: [], voice: true }
    expect(voiceNotePath(item, NOW)).toMatch(/^inbox\/2026-11-07 \d\d-10 A thought about quotes slashes\.md$/)
    expect(voiceNoteText(item, '[00:00] Me: Long.', 'daisy://session/x', 'Daisy')).toContain('## Transcript\n\n[00:00] Me: Long.\n\n[Open in Daisy](daisy://session/x)')
  })
})
