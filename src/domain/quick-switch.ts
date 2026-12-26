/**
 * Go to…: which notes, tasks and other screens a few typed letters mean, best first. The items are folded once
 * when the list is read, so each key pressed only compares strings.
 */
export type SwitchKind = 'note' | 'canvas' | 'base' | 'pdf' | 'task' | 'project' | 'screen'

export interface SwitchItem {
  /** What the recent list remembers it by: the path, or `task:id`, `project:id`. */
  key: string
  kind: SwitchKind
  name: string
  /** The path it is found by and, without the name, the folder shown beside it. */
  path: string | null
  aliases: readonly string[]
  /** Finished or archived: below an equal match that is not. */
  quiet?: boolean
}

export interface PreparedItem {
  item: SwitchItem
  name: string
  aliases: string[]
  path: string
}

export interface SwitchHit {
  item: SwitchItem
  /** The alias that was matched, when it was not the name. */
  alias: string | null
  /** Matched letters in the name, or in the alias when there is one, as [from, to). */
  marks: Array<[number, number]>
}

/** Lower case, ё as е, one character for each one of the text, so places found here are places in the text. */
export function foldName(text: string): string {
  const lower = text.toLowerCase().replace(/ё/g, 'е')
  if (lower.length === text.length) return lower
  return [...text].map((char) => {
    const small = char.toLowerCase().replace(/ё/g, 'е')
    return small.length === char.length ? small : char
  }).join('')
}

export function prepareItems(items: readonly SwitchItem[]): PreparedItem[] {
  // A name written on a Mac disk may hold й as two characters; one form for the eye and for the search.
  return items.map((raw) => {
    const item = { ...raw, name: raw.name.normalize('NFC'), aliases: raw.aliases.map((alias) => alias.normalize('NFC')) }
    return { item, name: foldName(item.name), aliases: item.aliases.map(foldName), path: foldName((item.path ?? '').normalize('NFC')) }
  })
}

const LETTER = /[\p{L}\p{N}]/u

const wordStart = (text: string, at: number): boolean => at === 0 || !LETTER.test(text[at - 1]!)

/** Where `word` stands in `text`: at the start of a word when it can. */
function findWord(text: string, word: string): { at: number; start: boolean } | null {
  let first = -1
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (wordStart(text, at)) return { at, start: true }
    if (first < 0) first = at
  }
  return first < 0 ? null : { at: first, start: false }
}

/** The letters in order with anything between them, taking the start of a word where the next letter allows it. */
function findLetters(text: string, letters: string): { marks: Array<[number, number]>; runs: number } | null {
  const run = (jump: boolean): number[] | null => {
    const found: number[] = []
    let from = 0
    for (const letter of letters) {
      let at = text.indexOf(letter, from)
      if (at < 0) return null
      if (jump && at !== from) {
        for (let next = at; next >= 0; next = text.indexOf(letter, next + 1)) {
          if (wordStart(text, next)) { at = next; break }
        }
      }
      found.push(at)
      from = at + 1
    }
    return found
  }
  const found = run(true) ?? run(false)
  if (!found) return null
  const marks: Array<[number, number]> = []
  for (const at of found) {
    const last = marks[marks.length - 1]
    if (last && last[1] === at) last[1] = at + 1
    else marks.push([at, at + 1])
  }
  return { marks, runs: marks.length }
}

interface Match {
  score: number
  marks: Array<[number, number]>
}

const EXACT = 1000
const PREFIX = 900
const WORD = 800
const WORDS = 700
const INSIDE = 600
const LETTERS = 400
const PATH = 200

/** One name against the query. The steps are 100 apart; what is added within a step stays below that. */
function matchName(text: string, query: string, words: readonly string[]): Match | null {
  if (text.length === 0) return null
  const short = Math.max(0, 20 - text.length / 4)
  if (text === query) return { score: EXACT, marks: [[0, text.length]] }
  if (text.startsWith(query)) return { score: PREFIX + short, marks: [[0, query.length]] }
  const whole = findWord(text, query)
  if (whole?.start) return { score: WORD + short, marks: [[whole.at, whole.at + query.length]] }
  if (words.length > 1) {
    const places = words.map((word) => ({ word, place: findWord(text, word) }))
    if (places.every(({ place }) => place)) {
      const starts = places.filter(({ place }) => place!.start).length / places.length
      const marks = places.map(({ word, place }): [number, number] => [place!.at, place!.at + word.length]).sort((a, b) => a[0] - b[0])
      return { score: (starts === 1 ? WORDS : INSIDE) + short, marks: joined(marks) }
    }
  }
  if (whole) return { score: INSIDE + short, marks: [[whole.at, whole.at + query.length]] }
  const letters = findLetters(text, words.join(''))
  if (!letters) return null
  // Letters scattered one by one over a long name are a guess, not a match.
  const spread = letters.runs / Math.max(1, words.join('').length)
  return { score: LETTERS + 60 * (1 - spread) + short / 2, marks: letters.marks }
}

function joined(marks: Array<[number, number]>): Array<[number, number]> {
  const result: Array<[number, number]> = []
  for (const mark of marks) {
    const last = result[result.length - 1]
    if (last && mark[0] <= last[1]) last[1] = Math.max(last[1], mark[1])
    else result.push([...mark])
  }
  return result
}

/** The best matches first. `recent` holds keys, the last opened first; `current` is what is open now. */
export function rankItems(items: readonly PreparedItem[], rawQuery: string, recent: readonly string[], limit = 50): SwitchHit[] {
  const query = foldName(rawQuery.normalize('NFC')).trim().replace(/\s+/g, ' ')
  if (query.length === 0) return []
  const words = query.split(' ')
  const age = new Map(recent.map((key, index) => [key, index]))
  const hits: Array<SwitchHit & { score: number }> = []
  for (const prepared of items) {
    let best = matchName(prepared.name, query, words)
    let alias: string | null = null
    prepared.aliases.forEach((text, index) => {
      const match = matchName(text, query, words)
      // An alias has to be better than the name to be shown instead of it.
      if (match && match.score - 5 > (best?.score ?? 0)) {
        best = { ...match, score: match.score - 5 }
        alias = prepared.item.aliases[index]!
      }
    })
    if (!best || best.score < INSIDE) {
      const path = prepared.path
      const inPath = path.length > 0 && words.every((word) => path.includes(word))
      if (inPath) {
        const score = LETTERS + 70
        if (!best || best.score < score) { best = { score, marks: [] }; alias = null }
      } else if (!best && path.length > 0) {
        const letters = findLetters(path, words.join(''))
        if (letters && letters.runs <= Math.max(2, words.join('').length / 2)) best = { score: PATH, marks: [] }
      }
    }
    if (!best) continue
    const seen = age.get(prepared.item.key)
    const boost = seen === undefined ? 0 : Math.max(5, 60 - seen * 2)
    hits.push({ item: prepared.item, alias, marks: best.marks, score: best.score + boost - (prepared.item.quiet ? 30 : 0) })
  }
  hits.sort((a, b) => b.score - a.score || a.item.name.length - b.item.name.length || (a.item.name < b.item.name ? -1 : a.item.name > b.item.name ? 1 : a.item.key < b.item.key ? -1 : 1))
  return hits.slice(0, limit).map(({ item, alias, marks }) => ({ item, alias, marks }))
}

/** What an empty box shows: the last opened, without what is open now and what is no longer there. */
export function recentItems(items: readonly PreparedItem[], recent: readonly string[], current: string | null, limit = 12): SwitchHit[] {
  const byKey = new Map(items.map((prepared) => [prepared.item.key, prepared.item]))
  return recent.filter((key) => key !== current).flatMap((key) => byKey.get(key) ?? []).slice(0, limit).map((item) => ({ item, alias: null, marks: [] }))
}

/** The key put on top of the list of the last opened. */
export function withRecent(recent: readonly string[], key: string, limit = 60): string[] {
  return [key, ...recent.filter((item) => item !== key)].slice(0, limit)
}
