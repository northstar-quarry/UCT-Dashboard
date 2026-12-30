// Every page that saves a trade, a position or an option strategy says so to the WHOLE Journal. Each used to refresh its
// own list of requests and miss others (a board's tiles kept the old numbers after a trade was logged, found
// 2026-12-22; the change counter that would have caught it is only polled in market hours).
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BOARD_DATA_KEY } from '../board/useBoardData'
import { invalidateJournal, isJournalDataKey } from './invalidateJournal'

const ROOT = resolve(process.cwd(), 'src/pages/journal-2-0')
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(join(dir, e.name))
  : /\.jsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []))
// A page that names one of the three books and sends something: lib/sendJson.js always sends, a page's own jsonFetch when it says how.
const BOOK = /[`'"]\/api\/j2\/(?:trades|positions|options)\b/
const SENDS = /\bsendJson\(|\bjsonFetch\([^)]*?['"](?:POST|PUT|PATCH|DELETE)['"]|\bpatchJson\(/
const saves = text => BOOK.test(text) && SENDS.test(text)

describe('a saved trade is told to the whole Journal', () => {
  const writers = files(ROOT).filter(f => saves(readFileSync(f, 'utf8')))
  it('finds the pages that save', () => {
    expect(writers.map(f => f.replace(/\\/g, '/').split('/').pop()).sort()).toEqual(expect.arrayContaining(['LogExtraDialog.jsx', 'LogTradeButton.jsx', 'OpenPositionsTab.jsx', 'TodaySurface.jsx', 'TradeJournalTab.jsx', 'tradeSaves.js', 'useJ2Adherence.js', 'usePositionActions.jsx']))
    expect(saves("await jsonFetch('/api/j2/trades')")).toBe(false)     // CONTROL: a read is not a save
  })
  it.each(files(ROOT).filter(f => saves(readFileSync(f, 'utf8'))).map(f => [f.slice(ROOT.length + 1), f]))('%s does', (_name, f) => {
    const text = readFileSync(f, 'utf8')
    expect(text).toMatch(/invalidateJournal\((?:mutate|everywhere)\)/)
    expect(text).not.toMatch(/mutate\(\(key\) => typeof key === 'string'/)      // no list of its own beside it
  })
  it('and that reaches a board\'s own request, whose key is a list', () => {
    expect(isJournalDataKey([BOARD_DATA_KEY, '[]'])).toBe(true)
    const mutate = vi.fn()
    invalidateJournal(mutate)
    expect(mutate.mock.calls[0][0]([BOARD_DATA_KEY, '[]'])).toBe(true)
  })
})
