// ⭐⭐ (2026-12-12) the self-check reads a script's DRAWINGS with the chart's own reader options and the server's supply.
// Synthetic scripts, synthetic bars.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { answer, drawingReaderOpts, placedOf } from './doorVerifyDrawings.js'
import { memberPaneDefinition } from '../memberPane/memberPaneDefinition.js'
import { hostObjectReaderOpts } from '../../engine/hostObjects.js'
import { headlessContextOf } from '../../engine/headlessCompute.js'

/** The chart's reader inputs this check cannot supply. ⛔ Every name `hostObjectReaderOpts` reads is supplied by
 *  `headlessContextOf` or listed here: a drawing that needs one of these is NOT CHECKED, never blank. Kept in this rail, not
 *  in the product: `barIndexFromFirstBar` is the harness's statement and no member surface may name it (C45). */
// `newestBarUnconfirmed` (2026-12-23): the self-check runs over finished history, so its newest bar is always confirmed
// `momentMs` (2026-12-23): nor is it computed at a member's moment: `timenow` is the newest bar's time here, as in a scan
// (`sym`: read only for whether the chart is a coin's, and that is supplied as `utcDay`)
const READER_INPUTS_NOT_SUPPLIED = ['lowerTf', 'barIndexFromFirstBar', 'newestBarUnconfirmed', 'momentMs', 'sym']

const FLAG = fs.readFileSync(path.resolve(process.cwd(), 'src/components/chart/engine/objectsOnlyPaneGate.js'), 'utf8')
  .match(/(VITE_[A-Z0-9_]+)\s*===\s*'1'/)[1]
const mk = (b) => Array.from({ length: 300 }, (_, i) => ({ t: new Date(Date.UTC(2024, 0, 2) + i * 86400000).toISOString().slice(0, 10),
  o: b + i, h: b + 2 + i, l: b - 2 + i, c: b + 1 + i, v: 1e6 }))
const BARS = mk(100)
const SPY = mk(400)
const HEAD = '//@version=5\nindicator("t", overlay=true)\ns = request.security("AMEX:SPY", timeframe.period, close)\nplot(close)\n'
const LABEL = `${HEAD}if barstate.islast and s > 0\n    label.new(bar_index, high, "SPY " + str.tostring(s))`
const TABLE = `${HEAD}var table t = table.new(position.top_right, 1, 1)\nif barstate.islast\n    table.cell(t, 0, 0, str.tostring(s))`
const REQ = { lane: 'pine', bars: BARS, sym: 'AAPL', tf: 'D', chartExchange: 'NASDAQ', cut: 0 }
const SUPPLY = { otherBars: { SPY }, exchanges: { SPY: 'NYSE Arca' } }
const defOf = (source) => memberPaneDefinition({ source, id: 'u_reader', name: 'r' }).definition

beforeEach(() => { vi.stubEnv(FLAG, '1') })
afterEach(() => { vi.unstubAllEnvs() })

describe('drawings that stand on another symbol', () => {
  it('a label read off SPY is counted as drawn when the server supplies SPY', () => {
    const a = answer({ ...REQ, source: LABEL, ...SUPPLY })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.drawings.live.label).toBe(1)
  })
  it('a table cell holds SPY\'s value, never a blank', () => {
    const placed = placedOf(defOf(TABLE), BARS, { sym: 'AAPL', tf: 'D', exchange: 'NASDAQ' }, 10,
      { otherBars: SUPPLY.otherBars, exchangeOf: () => 'NYSE Arca' })
    expect(placed).toHaveLength(1)
    expect(JSON.stringify(placed[0].cells)).toContain(String(SPY[SPY.length - 1].c))
  })
  it('CONTROL: without the supply the check asks for it (not checked), and never says blank', () => {
    const a = answer({ ...REQ, source: LABEL })
    expect(a.ok).toBe(false)
    expect(a.needs).toEqual(['SPY'])
    expect(a.drawings).toBeUndefined()
  })
  it('CONTROL: a label whose condition is really false is still counted as none', () => {
    const a = answer({ ...REQ, source: LABEL.replace('s > 0', 's < 0'), ...SUPPLY })
    expect(a.ok).toBe(true)
    expect(Object.values(a.drawings.live).every((n) => n === 0)).toBe(true)
    expect(a.drawings.notChecked).toBeUndefined()
  })
})

describe('drawings that depend on history the check does not hold', () => {
  it('are NOT CHECKED, by name, never counted as none', () => {
    const src = '//@version=5\nindicator("t", overlay=true)\nplot(close)\nvar ls = array.new_label()\n'
      + 'if bar_index % 10 == 0\n    array.push(ls, label.new(bar_index, high, "x"))\n'
      + 'if array.size(ls) > 5 and close > 103\n    label.delete(array.pop(ls))'
    const a = answer({ ...REQ, source: src, placed: 10 })
    expect(a.ok).toBe(true)
    expect(a.drawings.live).toBe(null)
    expect(a.drawings.notChecked).toBe('objects:off-listing')
    expect(a.drawings.placed).toBe(null)
  })
})

describe('the chart and the self-check cannot drift apart', () => {
  it('every context name the chart\'s reader options read is supplied here or declared as not supplied', () => {
    const read = new Set()
    hostObjectReaderOpts(new Proxy({}, { get: (_t, k) => { if (typeof k === 'string') read.add(k); return undefined } }), undefined)
    expect(read.size).toBeGreaterThan(5)
    const ctx = headlessContextOf(defOf(LABEL), { tf: 'D', symbol: { ticker: 'AAPL' }, otherBars: { SPY }, exchangeOf: () => 'NYSE Arca' })
    const unsaid = [...read].filter((k) => !(k in ctx) && !READER_INPUTS_NOT_SUPPLIED.includes(k))
    expect(unsaid, 'the chart now hands its drawing reader these too: supply them here, or declare them not supplied').toEqual([])
    expect(READER_INPUTS_NOT_SUPPLIED.filter((k) => !read.has(k) || k in ctx), 'stale').toEqual([])
  })
  it('the options handed are the chart\'s own over the context the columns were computed with', () => {
    const def = defOf(LABEL)
    const exchangeOf = () => 'NYSE Arca'
    const got = drawingReaderOpts(def, { sym: 'AAPL', tf: 'D', exchange: 'NASDAQ' }, { otherBars: { SPY }, exchangeOf })
    expect(got.secondary.get('SPY').bars).toBe(SPY)
    expect(got.exchangeOf).toBe(exchangeOf)
    expect(got.symbol).toEqual({ ticker: 'AAPL', exchange: 'NASDAQ' })
    expect(got.newestBarIsForming).toBe(false)
  })
})
