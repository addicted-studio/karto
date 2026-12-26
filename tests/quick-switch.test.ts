import { describe, expect, it } from 'vitest'
import { foldName, prepareItems, rankItems, recentItems, withRecent, type SwitchItem } from '../src/domain/quick-switch'

const note = (path: string, aliases: string[] = []): SwitchItem => ({ key: path, kind: 'note', name: path.split('/').pop()!.replace(/\.md$/, ''), path, aliases })
const find = (items: SwitchItem[], query: string, recent: string[] = []): string[] => rankItems(prepareItems(items), query, recent).map((hit) => hit.item.key)

describe('Go to…', () => {
  it('ranks the exact name, then its start, a word in it, and letters in order', () => {
    const items = [note('Mini apps.md'), note('Reading map.md'), note('Mapping.md'), note('Map.md'), note('Roadmap.md')]
    expect(find(items, 'map')).toEqual(['Map.md', 'Mapping.md', 'Reading map.md', 'Roadmap.md', 'Mini apps.md'])
  })

  it('reads Cyrillic without case, ё as е, and й in either form', () => {
    const items = [note('Ёлка.md'), note('Перелёт в Токио.md'), note(`${'Чай'.normalize('NFD')}.md`)]
    expect(find(items, 'елка')).toEqual(['Ёлка.md'])
    expect(find(items, 'ПЕРЕЛЕТ')).toEqual(['Перелёт в Токио.md'])
    expect(find(items, 'чай')).toHaveLength(1)
    expect(foldName('İЁ')).toHaveLength(2)
  })

  it('takes words in any order and marks each', () => {
    const [hit] = rankItems(prepareItems([note('Budget for the trip.md')]), 'trip bud', [])
    expect(hit!.marks).toEqual([[0, 3], [15, 19]])
  })

  it('finds by an alias and says which', () => {
    const items = [note('Notes/market.md', ['Рынок', 'Price list']), note('Notes/pricing.md')]
    const hits = rankItems(prepareItems(items), 'рынок', [])
    expect(hits).toMatchObject([{ item: { key: 'Notes/market.md' }, alias: 'Рынок', marks: [[0, 5]] }])
    expect(rankItems(prepareItems(items), 'market', [])[0]!.alias).toBeNull()
  })

  it('finds by the folder, below a name', () => {
    expect(find([note('Travel/Packing.md'), note('Travel plans.md')], 'travel')).toEqual(['Travel plans.md', 'Travel/Packing.md'])
    expect(find([note('a/one.md'), note('b/one.md')], 'b/one')).toEqual(['b/one.md'])
  })

  it('puts the last opened higher among like ones, not over a better name', () => {
    const items = [note('Plan A.md'), note('Plan B.md'), note('Plan.md')]
    expect(find(items, 'plan', ['Plan B.md'])).toEqual(['Plan.md', 'Plan B.md', 'Plan A.md'])
  })

  it('shows what is finished below what is not', () => {
    const task = (id: string, quiet: boolean): SwitchItem => ({ key: `task:${id}`, kind: 'task', name: 'Call the bank', path: `Tasks/${id}.md`, aliases: [], quiet })
    expect(find([task('done', true), task('open', false)], 'call')).toEqual(['task:open', 'task:done'])
  })

  it('has nothing for letters that are not there', () => {
    expect(find([note('Plan.md')], 'xyz')).toEqual([])
    expect(find([note('Plan.md')], '   ')).toEqual([])
  })

  it('lists the last opened without the one in front and those gone', () => {
    const items = prepareItems([note('a.md'), note('b.md'), note('c.md')])
    expect(recentItems(items, ['a.md', 'gone.md', 'c.md', 'b.md'], 'a.md').map((hit) => hit.item.key)).toEqual(['c.md', 'b.md'])
    expect(withRecent(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b'])
  })

  it('answers a key within a frame or two on 10,000 notes', () => {
    const words = ['Meeting', 'Budget', 'Перелёт', 'Roadmap', 'Сводка', 'Research', 'Trip', 'Идея', 'Report', 'Draft']
    const items = Array.from({ length: 10_000 }, (_, index) => note(`Folder ${index % 97}/${words[index % 10]} ${words[(index * 7 + 3) % 10]} ${index}.md`, index % 5 === 0 ? [`Alias ${index}`] : []))
    const prepared = prepareItems(items)
    const queries = ['m', 'me', 'budget', 'перелет', 'rdmp', 'report 99', 'folder 12', 'zzzz']
    const times = queries.map((query) => {
      const runs = Array.from({ length: 5 }, () => {
        const start = performance.now()
        rankItems(prepared, query, ['x'])
        return performance.now() - start
      }).sort((a, b) => a - b)
      return runs[2]!
    })
    console.log(`Go to… on 10,000 notes, median ms: ${queries.map((query, index) => `${query} ${times[index]!.toFixed(1)}`).join(', ')}`)
    expect(Math.max(...times)).toBeLessThan(100)
  })
})
