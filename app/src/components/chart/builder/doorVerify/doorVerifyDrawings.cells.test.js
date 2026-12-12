// ⭐⭐ (2026-12-12, fix lane G, canary stats_table-008) THE VALUE CELLS OF A FORMULA'S TABLE ARE NAMED TO THE SELF-CHECK, AND A CELL
// THAT NEVER HAS A VALUE COMES WITH THE PART OF ITS FORMULA THAT HAS NONE. Synthetic bars.
import { describe, expect, it } from 'vitest'
import { answer } from './doorVerifyDrawings.js'

const num = (value) => ({ type: 'num', value })
const s = (name) => ({ type: 'series', name })
const call = (name, ...args) => ({ type: 'call', name, args })
const op = (name, ...args) => ({ type: 'op', name, args })
const BARS = Array.from({ length: 120 }, (_, i) => {
  const c = 100 + 8 * Math.sin(i / 6) + i / 20
  return { t: new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10), o: c, h: c + 1, l: c - 1, c, v: 1000 }
})
const build = (trees, cells) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: 'r', ops: [
  { op: 'create', name: 'x', placement: 'price', primary: 'a', outputs: Object.entries(trees).map(([key, tree]) => ({ key, label: key, hidden: true, tree })) },
  ...(cells ? [{ op: 'set_table', position: 'top_right', cells }] : [])] })
const ask = (trees, cells, extra = {}) => answer({ lane: 'formula', envelope: build(trees, cells), bars: BARS, sym: 'AAPL', tf: 'D', cut: 0, ...extra })

const GOOD = call('sma', s('close'), num(5))
// the longest run of bars since an event these bars never hold: there is no bar to count from, so it is never known. (Until #5026 the
// example was the bars since a 60-bar high, blank because the first 59 bars are unknown; the engine now counts from the first high it
// knows, bar 81 here, and that is right: bars 81 to 85 read 0, bar 118 reads 33.)
const NEVER = call('cummax', op('-', call('cumSince', num(1), op('>', s('high'), num(100000))), num(1)))
const TWO = [{ row: 0, col: 0, text: 'Average' }, { row: 0, col: 1, output: 'a' }, { row: 1, col: 0, text: 'Longest' }, { row: 1, col: 1, output: 'b' }]

describe("a formula table's value cells", () => {
  it('each is named with the words beside it', () => {
    const a = ask({ a: GOOD, b: call('sma', s('close'), num(9)) }, TWO)
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.cells).toEqual([{ key: 'a', label: 'Average' }, { key: 'b', label: 'Longest' }])
  })
  it('a cell in a grid carries its row and its column', () => {
    const a = ask({ a: GOOD }, [{ row: 0, col: 0, text: 'Span' }, { row: 0, col: 1, text: 'Change' }, { row: 1, col: 0, text: '1W' }, { row: 1, col: 1, output: 'a' }])
    expect(a.cells).toEqual([{ key: 'a', label: '1W, Change' }])
  })
  it('asked for the parts: the blank cell names the part with no value and the engine\'s reason; the good one names none', () => {
    const a = ask({ a: GOOD, b: NEVER }, TWO, { parts: true })
    expect(a.columns.b.every((v) => v === null)).toBe(true)
    expect(a.cells[0]).toEqual({ key: 'a', label: 'Average' })
    expect(a.cells[1].part).toMatch(/^cumSince\(1, high > 100000\)$/)
    expect(a.cells[1].code).toBe('vwap:before-first-anchor')
  })
  it('CONTROL: bars since a 60-bar high are known from the first one these bars know, so no part is named', () => {
    const longest = call('cummax', op('-', call('cumSince', num(1), op('>=', s('high'), call('highest', s('high'), num(60)))), num(1)))
    const a = ask({ a: GOOD, b: longest }, TWO, { parts: true })
    expect([a.columns.b.findIndex((v) => v !== null), a.columns.b[85], a.columns.b[86], a.columns.b[118]]).toEqual([81, 0, 1, 33])
    expect(a.cells[1]).toEqual({ key: 'b', label: 'Longest' })
  })
  it('a part inside a larger formula is the one named, never a blank written on purpose', () => {
    const inside = op('?:', op('<', s('close'), num(0)), op('/', num(0), num(0)), op('*', NEVER, num(2)))
    const a = ask({ a: GOOD, b: inside }, TWO, { parts: true })
    expect(a.cells[1].part).toMatch(/^cumSince\(/)
  })
  it('CONTROL: not asked, no part is looked for; and a build with no table has no cells', () => {
    expect(ask({ a: GOOD, b: NEVER }, TWO).cells[1]).toEqual({ key: 'b', label: 'Longest' })
    expect(ask({ a: GOOD }, null).cells).toBeUndefined()
  })
})
