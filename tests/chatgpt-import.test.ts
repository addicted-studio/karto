import { describe, expect, it } from 'vitest'
import { conversationFileName, conversationNote, memoryItems, memoryNote, parseConversations } from '../src/domain/chatgpt-import'

const EXPORT = [
  {
    title: 'Landing page: copy?',
    create_time: 1762400000,
    update_time: 1762450000,
    current_node: 'c',
    mapping: {
      root: { id: 'root', message: null, parent: null, children: ['s'] },
      s: { id: 's', message: { author: { role: 'system' }, content: { content_type: 'text', parts: [''] } }, parent: 'root', children: ['a'] },
      a: { id: 'a', message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['Write a headline for my blog'] } }, parent: 's', children: ['b'] },
      b: { id: 'b', message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['How about: **Less noise, more signal**'] } }, parent: 'a', children: ['c'] },
      c: { id: 'c', message: { author: { role: 'user' }, content: { content_type: 'multimodal_text', parts: [{ asset_pointer: 'file-service://x' }, 'And a shorter one'] } }, parent: 'b', children: [] },
    },
  },
  {
    title: 'Script',
    create_time: 1762300000,
    mapping: {
      r: { id: 'r', message: null, parent: null, children: ['u'] },
      u: { id: 'u', message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['Give me a script'] } }, parent: 'r', children: ['t'] },
      t: { id: 't', message: { author: { role: 'tool' }, content: { content_type: 'text', parts: ['tool noise'] } }, parent: 'u', children: ['k'] },
      k: { id: 'k', message: { author: { role: 'assistant' }, content: { content_type: 'code', language: 'python', text: 'print(1)\n' } }, parent: 't', children: [] },
    },
  },
  { title: 'Empty', mapping: { r: { id: 'r', message: null, parent: null, children: [] } } },
]

describe('ChatGPT export', () => {
  it('walks each chat from its last message to the root and keeps only what was said', () => {
    const chats = parseConversations(EXPORT)
    expect(chats.map((chat) => chat.title)).toEqual(['Landing page: copy?', 'Script'])
    expect(chats[0]!.turns.map((turn) => `${turn.role}: ${turn.text}`)).toEqual([
      'user: Write a headline for my blog',
      'assistant: How about: **Less noise, more signal**',
      'user: And a shorter one',
    ])
    expect(chats[1]!.turns[1]).toEqual({ role: 'assistant', text: '```python\nprint(1)\n```' })
    expect(chats[0]!.created?.getFullYear()).toBe(2025)
    expect(parseConversations({ nope: true })).toEqual([])
  })

  it('names and writes the note', () => {
    const chats = parseConversations(EXPORT)
    expect(conversationFileName(chats[0]!)).toBe('Landing page copy.md')
    expect(conversationFileName({ title: '   ', created: null, updated: null, turns: [] })).toBe('Untitled chat.md')
    const note = conversationNote(chats[0]!)
    expect(note.startsWith('---\ntype: chat\nsource: chatgpt\ndate: 2025-11-0')).toBe(true)
    expect(note).toMatch(/updated: 2025-11-0[67]\ntags: \[chatgpt\]\n---\n\n# Landing page: copy\?\n\n\*\*Я:\*\*\n\nWrite a headline for my blog\n\n---\n\n\*\*ChatGPT:\*\*/)
  })

  it('collects memories in the shapes exports use, and skips an empty memory note', () => {
    expect(memoryItems(['Likes short answers', { content: 'Lives in Panglao' }, { text: 'Runs a studio' }, 7])).toEqual(['Likes short answers', 'Lives in Panglao', 'Runs a studio'])
    expect(memoryItems({ memories: ['a'] })).toEqual(['a'])
    const note = memoryNote(['Likes short answers'], 'Answer briefly.', new Date(2026, 10, 7))
    expect(note).toContain('## Custom instructions\n\nAnswer briefly.')
    expect(note).toContain('## Memories\n\n- Likes short answers')
    expect(memoryNote([], null, new Date())).toBeNull()
  })
})
