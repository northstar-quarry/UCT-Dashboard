// ⭐⭐ (2026-12-22) A PORTED DEEPVUE PROGRAM THAT NAMES MARKET BREADTH AS A SYMBOL ('ADV-NYSE') DRAWS UCT'S OWN COUNT
// ('NYSE:ADV'), exactly as `bar.data('NYSE:ADV')` reads it, and the indicator says so.
//
// The ports are the server's own (`tests/test_deepvue_breadth_symbols.py` holds each `<name>.ported.js` to
// `port_deepvue`), and both engines are held to the same plain arithmetic on the same rows.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeFor, columnErrors, externalReadNotices } from './nativeRegistry'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { textInputCommit, fieldFromInput } from '../indicatorRegistry'
import { symTickersOf } from './otherSymbols'
import { instanceDocumentForFetch } from './symbolInputs.js'
import { dailyReadSupplyFor, dailyReadNeeds } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS, secondaryBarsUrl } from './secondaryBars.js'
import { scriptReadRefusal } from './jsLane/scriptReads.js'
import { DEEPVUE_BREADTH_CODE, breadthNote } from './jsLane/deepvueReads.js'
import { DAILY_READ_NO_DAILY_BARS } from './ast/interpret'
import './jsLane/install.js'

const DIR = path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/deepvue_breadth')
const ported = (name) => fs.readFileSync(path.join(DIR, `${name}.ported.js`), 'utf8')
const DATA = { net_issues: ['NYSE:ADV', 'NYSE:DEC'], nasdaq_prices: ['NASDAQ:ADV', 'NASDAQ:DEC'], pick_exchange: ['NYSE:ADV', 'NASDAQ:ADV'], compare_symbol: [] }

const START = 4, GAP = 10
const BASE = { 'NYSE:ADV': [900, 37], 'NYSE:DEC': [700, 53], 'NASDAQ:ADV': [1900, 41], 'NASDAQ:DEC': [1700, 59] }
const DAYS = []
for (let d = Date.UTC(2026, 0, 5); DAYS.length < 24; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd !== 0 && wd !== 6) DAYS.push(new Date(d).toISOString().slice(0, 10))
}
const BARS = DAYS.map((t) => ({ t, o: 100, h: 102, l: 99, c: 101, v: 1000 }))
const OFF = { close: 0, open: -5, high: 20, low: -15 }
const at = (read, i, field = 'close') => (i < START || i === GAP ? null : BASE[read][0] + (i * BASE[read][1]) % 200 + OFF[field])
const rowsOf = (read) => DAYS.map((t, i) => (at(read, i) === null ? null
  : { t, o: at(read, i, 'open'), h: at(read, i, 'high'), l: at(read, i, 'low'), c: at(read, i), v: 0 })).filter(Boolean)
const entry = (bars) => ({ status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: false })
const HELD = new Map([...Object.keys(BASE).map((r) => [r, entry(rowsOf(r))]),
  ['SPY', entry(DAYS.map((t, i) => ({ t, o: 1, h: 1, l: 1, c: 500 + i, v: 1 })))]])
const CTX = (extra = {}) => ({ tf: 'D', sym: 'AAPL', secondary: HELD, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null, ...extra })
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const each = (f) => DAYS.map((_, i) => f(i))

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

async function stored(name, source = ported(name), data = DATA[name]) {
  const ok = await checkJs(source, { bars: BARS })
  expect(ok).toMatchObject({ ok: true })
  const d = definitionFromScript({ source, data }, ok.meta, { id: 'u_dvb' })
  expect(validateDefinition(d).errors || []).toEqual([])
  return d
}
const NATIVE = (id) => `indicator({ data: ['${id}'], outputs: { r: {} }, compute(bar) { return { r: bar.data('${id}') } } })`
const noteOf = (d, c) => externalReadNotices(d, c).filter((n) => n.code === DEEPVUE_BREADTH_CODE)

describe('a ported Deepvue program reading market breadth', () => {
  it('⭐⭐⭐ THE CASE: it draws the difference of UCT\'s two counts, a missing day a gap, and says whose counts they are', async () => {
    const d = await stored('net_issues')
    expect(d.compute.symbols).toBeUndefined()
    const c = computeFor(d, BARS, {}, CTX())
    expect(columnErrors(c)).toEqual({})
    expect(vals(c.diff)).toEqual(each((i) => (at('NYSE:ADV', i) === null ? null : at('NYSE:ADV', i) - at('NYSE:DEC', i))))
    expect(noteOf(d, c)).toEqual([{ code: DEEPVUE_BREADTH_CODE, reason: 'The advancing and declining counts it reads (NYSE:ADV, NYSE:DEC) '
      + 'are UCT\'s own, over NYSE-listed companies only, and smaller than the official totals, so fixed levels in the script may need lowering.' }])
  })

  it('⭐ every price is the UCT read\'s, an average skips no gap, and the default gaps mode carries nothing forward', async () => {
    const d = await stored('nasdaq_prices')
    const c = computeFor(d, BARS, {}, CTX())
    expect(columnErrors(c)).toEqual({})
    for (const [k, f] of [['o', 'open'], ['h', 'high'], ['l', 'low'], ['c', 'close']]) expect(vals(c[k])).toEqual(each((i) => at('NASDAQ:ADV', i, f)))
    expect(vals(c.v)).toEqual(each(() => null))
    expect(vals(c.before)).toEqual(each((i) => (at('NASDAQ:ADV', i) === null ? null : at('NASDAQ:ADV', i - 1))))
    vals(c.avg).forEach((v, i) => {
      const w = i < 2 ? [null] : [i - 2, i - 1, i].map((j) => at('NASDAQ:DEC', j))
      if (w.includes(null)) expect(v).toBeNull(); else expect(v).toBeCloseTo((w[0] + w[1] + w[2]) / 3, 9)
    })
  })

  it('⭐ its values are bar.data\'s for the same read, and the browser asks the same published door', async () => {
    const d = await stored('pick_exchange')
    const n = await stored('native', NATIVE('NYSE:ADV'), ['NYSE:ADV'])
    expect(vals(computeFor(d, BARS, {}, CTX()).c)).toEqual(vals(computeFor(n, BARS, {}, CTX()).r))
    expect(symTickersOf(d)).toEqual(['NASDAQ:ADV', 'NYSE:ADV'])
    expect(secondaryBarsUrl('NYSE:ADV', 'D', 400)).toContain('pit=1')
  })

  it('⭐ below a day it is bar.data\'s last finished day, never the day the bar is inside; with no daily bars both refuse', async () => {
    const five = DAYS.slice(12, 16).flatMap((t) => [0, 1].map((k) => ({ t: Date.parse(`${t}T14:30:00Z`) / 1000 + k * 300, o: 1, h: 2, l: 1, c: 1, v: 1 })))
    const frames = new Map([[frameKey('D', 'AAPL'), entry(BARS)], ...Object.keys(BASE).map((r) => [frameKey('D', r), entry(rowsOf(r))])])
    const ctx5 = (d, inputs = {}) => CTX({ tf: '5', dailyFrame: dailyReadSupplyFor(d, frames, 'AAPL', '5', inputs).frame })
    const d = await stored('pick_exchange')
    const n = await stored('native', NATIVE('NYSE:ADV'), ['NYSE:ADV'])
    const got = vals(computeFor(d, five, {}, ctx5(d)).c)
    expect(got).toEqual([11, 12, 13, 14].flatMap((i) => [at('NYSE:ADV', i), at('NYSE:ADV', i)]))
    expect(got).toEqual(vals(computeFor(n, five, {}, ctx5(n)).r))
    // a ticker setting pointed at breadth on this chart reads the same days
    const s = await stored('compare_symbol')
    const vs = { vs: 'ADV-NYSE' }
    expect(vals(computeFor(s, five, vs, ctx5(s, vs)).c)).toEqual(got)
    resetScriptColumns()
    for (const [x, k] of [[d, 'c'], [n, 'r']]) expect(columnErrors(computeFor(x, five, {}, CTX({ tf: '5' })))[k]).toMatchObject({ guard: DAILY_READ_NO_DAILY_BARS })
  })
})

describe('its symbol settings', () => {
  it('⭐ show the name of what is read, and a name typed as Deepvue spells it is kept as that read', async () => {
    const d = await stored('net_issues')
    const a = d.inputs.find((i) => i.key === 'a')
    expect(a).toMatchObject({ default: 'NYSE:ADV', scriptRead: 'symbol' })
    const field = fieldFromInput(a)
    expect(textInputCommit(field, 'adv-nasdaq')).toMatchObject({ ok: true, value: 'NASDAQ:ADV' })
    expect(textInputCommit(field, 'NYSE:DEC')).toMatchObject({ ok: true, value: 'NYSE:DEC' })
    expect(textInputCommit(field, 'brk.b')).toMatchObject({ ok: true, value: 'BRK.B' })
    expect(textInputCommit(field, 'TICK-NYSE').ok).toBe(false)
  })

  it('⭐⭐ a ticker setting pointed at breadth fetches, reads and says the breadth; pointed back it says nothing', async () => {
    const d = await stored('compare_symbol')
    const plain = computeFor(d, BARS, {}, CTX())
    expect(vals(plain.c)).toEqual(each((i) => 500 + i))
    expect(noteOf(d, plain)).toEqual([])
    for (const typed of ['ADV-NYSE', 'NYSE:ADV']) {
      expect(symTickersOf(instanceDocumentForFetch(d, { inputs: { vs: typed } }))).toContain('NYSE:ADV')
      expect(dailyReadNeeds(d, 'AAPL', { vs: typed })).toContain('NYSE:ADV')
      const c = computeFor(d, BARS, { vs: typed }, CTX())
      expect(columnErrors(c)).toEqual({})
      expect(vals(c.c)).toEqual(each((i) => at('NYSE:ADV', i)))
      expect(noteOf(d, c)).toHaveLength(1)
    }
  })

  it('a name with no counterpart stays refused by that name', async () => {
    const d = await stored('compare_symbol')
    const err = columnErrors(computeFor(d, BARS, { vs: 'TICK-NYSE' }, CTX())).c
    expect(err.guard).toBe('other-symbol:unservable')
    expect(err.message).toContain('TICK-NYSE')
    expect(err.message).not.toContain('bar.data')
  })
})

describe('everything that is not a Deepvue port', () => {
  it('⛔ a native script keeps its refusal, which names the read that serves the symbol', () => {
    const why = scriptReadRefusal({ compute: { kind: 'script', symbols: ['ADV-NYSE'] } })
    expect(why.guard).toBe('other-symbol:unservable')
    expect(why.message).toContain('a spelling the bar store cannot hold')
    expect(why.message).toContain('bar.data(\'NYSE:ADV\')')
  })

  it('⛔ a native script\'s setting maps nothing, and its own breadth read carries no Deepvue note', async () => {
    const src = `indicator({ inputs: { vs: { type: 'symbol', default: 'SPY' } }, outputs: { r: {} }, compute(bar) { return { r: bar.symbol(bar.input.vs) } } })`
    const s = await stored('native', src, [])
    expect(columnErrors(computeFor(s, BARS, { vs: 'ADV-NYSE' }, CTX())).r).toMatchObject({ guard: 'other-symbol:unservable' })
    const n = await stored('native', NATIVE('NYSE:ADV'), ['NYSE:ADV'])
    expect(noteOf(n, computeFor(n, BARS, {}, CTX()))).toEqual([])
    expect(breadthNote([])).toBeNull()
  })
})
