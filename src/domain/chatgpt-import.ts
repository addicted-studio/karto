/**
 * A ChatGPT data export (Settings → Data controls → Export) as notes: `conversations.json` holds every chat as
 * a tree of messages; each chat becomes one Markdown note with the turns in order, and the memories, when the
 * export has them, one note. Pure: the files are read and written by the controller.
 */

export interface ChatTurn {
  role: 'user' | 'assistant'
  text: string
}

export interface Conversation {
  title: string
  created: Date | null
  updated: Date | null
  turns: ChatTurn[]
}

export const CHATGPT_FOLDER = 'ChatGPT'
export const MEMORY_NOTE = `${CHATGPT_FOLDER}/Memory.md`

/** The conversations in `conversations.json`, each walked from its last message up to the root. */
export function parseConversations(value: unknown): Conversation[] {
  if (!Array.isArray(value)) return []
  const out: Conversation[] = []
  for (const item of value) {
    if (!isRecord(item) || !isRecord(item.mapping)) continue
    const nodes = item.mapping as Record<string, unknown>
    const turns: ChatTurn[] = []
    let cursor = typeof item.current_node === 'string' ? item.current_node : lastNode(nodes)
    const seen = new Set<string>()
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      const node = nodes[cursor]
      if (!isRecord(node)) break
      const turn = turnOf(node.message)
      if (turn) turns.push(turn)
      cursor = typeof node.parent === 'string' ? node.parent : null
    }
    turns.reverse()
    if (turns.length === 0) continue
    out.push({
      title: typeof item.title === 'string' && item.title.trim().length > 0 ? item.title.trim() : 'Untitled chat',
      created: stamp(item.create_time),
      updated: stamp(item.update_time),
      turns,
    })
  }
  return out
}

function lastNode(nodes: Record<string, unknown>): string | null {
  // No current_node: the node with no children is the end of the main thread.
  for (const [id, node] of Object.entries(nodes)) {
    if (isRecord(node) && Array.isArray(node.children) && node.children.length === 0) return id
  }
  return null
}

function turnOf(message: unknown): ChatTurn | null {
  if (!isRecord(message) || !isRecord(message.author) || !isRecord(message.content)) return null
  const role = message.author.role
  if (role !== 'user' && role !== 'assistant') return null
  const content = message.content
  const type = typeof content.content_type === 'string' ? content.content_type : 'text'
  let text = ''
  if (type === 'code' && typeof content.text === 'string') {
    const language = typeof content.language === 'string' && content.language !== 'unknown' ? content.language : ''
    text = `\`\`\`${language}\n${content.text.replace(/\n$/, '')}\n\`\`\``
  } else if (Array.isArray(content.parts)) {
    // Images and other attachments in a multimodal message are objects; only the words come along.
    text = content.parts.filter((part): part is string => typeof part === 'string').join('\n').trim()
  } else if (typeof content.text === 'string') {
    text = content.text.trim()
  }
  if (text.length === 0) return null
  return { role, text }
}

function stamp(value: unknown): Date | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return new Date(value * 1000)
}

/** `ChatGPT/<title>.md`, the title made safe as a file name and cut to a sane length. */
export function conversationFileName(conversation: Conversation): string {
  const clean = conversation.title.replace(/[\\/:*?"<>|\u0000-\u001f#[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim()
  return `${clean.length > 0 ? clean : 'Untitled chat'}.md`
}

export function conversationNote(conversation: Conversation): string {
  const date = conversation.created ? day(conversation.created) : null
  const updated = conversation.updated ? day(conversation.updated) : null
  const head = ['---', 'type: chat', 'source: chatgpt', ...(date ? [`date: ${date}`] : []), ...(updated ? [`updated: ${updated}`] : []), 'tags: [chatgpt]', '---', '']
  const body = conversation.turns.map((turn) => `**${turn.role === 'user' ? 'Я' : 'ChatGPT'}:**\n\n${turn.text}`).join('\n\n---\n\n')
  return `${head.join('\n')}\n# ${conversation.title}\n\n${body}\n`
}

/** Memories and custom instructions, when the export has them: one note, one line per memory. */
export function memoryNote(items: readonly string[], instructions: string | null, now: Date): string | null {
  const lines = items.map((item) => item.trim()).filter((item) => item.length > 0)
  if (lines.length === 0 && !instructions) return null
  const parts = ['---', 'type: reference', 'source: chatgpt', `date: ${day(now)}`, 'tags: [chatgpt, memory]', '---', '', '# What ChatGPT remembered', '']
  if (instructions) parts.push('## Custom instructions', '', instructions.trim(), '')
  if (lines.length > 0) parts.push('## Memories', '', ...lines.map((line) => `- ${line}`), '')
  return `${parts.join('\n')}`
}

/** The memory strings in whatever shape an export puts them: an array of strings, or of objects with text. */
export function memoryItems(value: unknown): string[] {
  const list = Array.isArray(value) ? value : isRecord(value) && Array.isArray(value.memories) ? value.memories : []
  const out: string[] = []
  for (const item of list) {
    if (typeof item === 'string') out.push(item)
    else if (isRecord(item)) {
      const text = [item.content, item.text, item.memory].find((field): field is string => typeof field === 'string')
      if (text) out.push(text)
    }
  }
  return out
}

function day(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
