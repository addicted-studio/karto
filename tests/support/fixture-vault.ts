import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const TASK_ID = '11111111-1111-4111-8111-111111111111'
export const DUPLICATE_ID = '33333333-3333-4333-8333-333333333333'

export const researchMarket = `---
# Kept user comment
title: "Market notes" # do not rewrite
aliases:
  - "Market map"
  - Рынок
cssclasses:
  - wide
flow:
  schema: 1
  kind: task
  id: "${TASK_ID}"
  title: "Research market opportunities"
  area: work
  project_id: "22222222-2222-4222-8222-222222222222"
  status: backlog # status comment
  assignee_id: null
  priority: normal
  due_date: null
  created_at: "2026-11-01T08:00:00Z"
  updated_at: "2026-11-01T08:00:00Z"
  completed_at: null
custom_field: "keep me"
---

# Research market opportunities

See [[Projects/Agent Desk|the desk]] and ![[diagrams/map.png]].

> [!warning] Pricing
> Compare [[Competitors]] before writing.

A paragraph with a block id. ^market-block

- [ ] Collect sources
- [x] Skim the brief

Unicode: café, 日本語, 中文.

| Col | Val |
| --- | --- |
| a | b |
`

export const crlfTask = [
  '---',
  'aliases:',
  '  - "CRLF alias"',
  'flow:',
  '  schema: 1',
  '  kind: task',
  '  id: "44444444-4444-4444-8444-444444444444"',
  '  title: "CRLF task"',
  '  status: backlog',
  '  updated_at: "2026-11-01T08:00:00Z"',
  '  completed_at: null',
  'note: "user field"',
  '---',
  '',
  'Wiki [[заметка]] and embed ![[files/картинка.png]].',
  'Callout stays below.',
  '',
  '> [!info] Note',
  '> Line with café.',
  '',
  'Block ^crlf-block',
  '',
].join('\r\n')

export const invalidYaml = `---
flow: [ this is not: valid yaml
  status: backlog
---

Body of the invalid file. café
Must stay byte-for-byte.
`

export const obsidianNote = [
  '---',
  '# alias comment',
  'aliases:',
  '  - "Market map"',
  '  - Рынок',
  'tags:',
  '  - research',
  '---',
  '',
  'See [[Projects/Agent Desk]] and [[Note|alias]].',
  '',
  '![[diagram.png]]',
  '',
  '> [!warning] Callout title',
  '> Body of the callout with [[wiki]] inside.',
  '',
  'A paragraph with a block id. ^block-id-01',
  '',
].join('\r\n')

function duplicate(id: string, title: string): string {
  return `---
flow:
  schema: 1
  kind: task
  id: "${id}"
  title: "${title}"
  status: backlog
  updated_at: "2026-11-01T08:00:00Z"
  completed_at: null
---

${title}
`
}

export interface FixtureFile {
  path: string
  contents: string
}

export function fixtureFiles(): FixtureFile[] {
  return [
    { path: 'Tasks/research-market.md', contents: researchMarket },
    { path: 'Tasks/crlf-task.md', contents: crlfTask },
    { path: 'Tasks/invalid-yaml.md', contents: invalidYaml },
    { path: 'Tasks/duplicate-a.md', contents: duplicate(DUPLICATE_ID, 'Duplicate A') },
    { path: 'Tasks/duplicate-b.md', contents: duplicate(DUPLICATE_ID, 'Duplicate B') },
    { path: 'Notes/plain.md', contents: 'A plain note.\n\nNo Karto metadata belongs here.\n' },
    { path: 'Notes/заметка.md', contents: 'Заметка с café и 日本語.\n' },
    { path: 'Notes/笔记.md', contents: '这是一张笔记。\n' },
    { path: 'Notes/spaced name/картинка note.md', contents: 'Unicode path with spaces.\n' },
    { path: 'Notes/crlf-obsidian.md', contents: obsidianNote },
    { path: '.obsidian/app.json', contents: '{ "synthetic": true }\n' },
    { path: '.obsidian/hidden.md', contents: 'This file must stay out of the index.\n' },
  ]
}

export function writeVault(root: string): void {
  for (const file of fixtureFiles()) {
    const absolute = join(root, file.path)
    mkdirSync(dirname(absolute), { recursive: true })
    writeFileSync(absolute, file.contents)
  }
}
