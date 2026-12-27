// @vitest-environment node
// ⭐⭐⭐ (2026-12-27) A SCRIPT'S SYMBOL SETTINGS, WHERE THE SCRIPT IS DRAWN BAR BY BAR: offered in the settings, fetched, and read by the run; and one
// that starts on a symbol UCT holds no bars of opens the script with that read blank, and says so. ⚰️ `input.symbol("NSE:NIFTY")` refused the whole
// script (47 of the collected ones), and a symbol the run did read was kept at the author's for good.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { projectMemberDocument } from '../../memberDocumentProjection'
import { stripParamInputs } from '../../paramInputs'
import { instanceDocumentForFetch } from '../../symbolInputs'
import { fetchableOtherSymbols } from '../../otherSymbols'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend'
import { runtimeRequestSupply, requestTargetsUnservable } from '../requestSupply'
import { computeFor } from '../../nativeRegistry'
import { openDoor, closeDoor, paste, walk } from './memberDoorRun'

const BARS = walk(1, 40)
const AAPL = walk(2, 40)
const MSFT = walk(3, 40)
const script = (...lines) => ['//@version=5', 'indicator("x")', ...lines, ''].join('\n')
const ONE = script('var n = 0', 'n := n + 1', 'sym = input.symbol("NSE:NIFTY", "Benchmark")', 'b = request.security(sym, "D", close)',
  'plot(ta.sma(b, 2), "bench")', 'plot(close + n * 0, "own")', 'plot(na(b) ? 1 : 0, "missing")')
const doc = (source) => {
  const b = memberPaneDefinition({ source, id: 'u_sym', name: 'a' })
  return { b, d: b.ok ? projectMemberDocument(b.definition) : null }
}
const fetched = (d, inputs) => fetchableOtherSymbols(instanceDocumentForFetch(d, { inputs }))
const starts = (b) => (b.notes || []).filter((n) => /which UCT has no bars for/.test(n.note))

beforeAll(openDoor)
afterAll(closeDoor)

describe('a symbol setting that starts on a symbol UCT has no bars for', () => {
  it('opens the script: that read is blank, everything else is drawn, and the note names the setting and the symbol', () => {
    const r = paste(ONE, { bars: BARS, supply: { AAPL } })
    expect(r.ok).toBe(true)
    expect(r.asked).toEqual([])
    const [bench, own, missing] = r.plots
    expect(bench.every((x) => Number.isNaN(x))).toBe(true)
    expect(own).toEqual(BARS.map((x) => x.c))
    expect(missing.every((x) => x === 1)).toBe(true)
    const said = starts(r.built)
    expect(said.map((n) => n.name)).toEqual(['NSE:NIFTY'])
    expect(said[0].note).toContain('`Benchmark`')
    expect(r.built.notes.some((n) => /Kept at the author/.test(n.note))).toBe(false)
  })
  it('an average over it, a version 4 setting and a weekly look-ahead read open too', () => {
    expect(doc(script('s = input.symbol("OANDA:XAUUSD")', 'plot(ta.sma(request.security(s, "D", close), 5))', 'plot(close)')).b.ok).toBe(true)
    expect(doc('//@version=4\nstudy("x")\ns = input(title="T", type=input.symbol, defval="BITMEX:XBTUSD")\nplot(security(s, "W", close))\n').b.ok).toBe(true)
    expect(doc(script('s = input.symbol("CME_MINI:ES1!")', 'plot(request.security(s, "W", close, lookahead = barmerge.lookahead_on))', 'plot(close)')).b.ok).toBe(true)
  })
  it('a symbol the script writes itself cannot be changed, and still stops it by name', () => {
    const { b } = doc(script('plot(request.security("NSE:NIFTY", "D", close))'))
    expect(b.ok).toBe(false)
    expect(b.reason).toContain('NSE:NIFTY')
  })
  it('one the member chose is refused by name, never left blank', () => {
    const at = (v) => buildRuntimeIr(ONE, { bars: [], pane: true, inputs: { sym: v }, inputDefaults: { sym: v } })
    expect(at('TSX:RY').ok).toBe(false)
    expect(at('TSX:RY').refusal.message).toContain('TSX:RY')
    expect(at('NSE:NIFTY').ok).toBe(true)
    expect(at('NASDAQ:AAPL').ir.requests[0].target).toMatchObject({ ticker: 'AAPL', venue: 'NASDAQ' })
    expect(at('NASDAQ:AAPL').ir.requests[0].target.unheld).toBeUndefined()
  })
  it('its target names no ticker, asks for nothing, and is a series with no bar behind any chart bar', () => {
    const [{ target }] = buildRuntimeIr(ONE, { bars: [], pane: true }).ir.requests
    expect(target).toMatchObject({ own: false, ticker: null, venue: null, unheld: { symbol: 'NSE:NIFTY', title: 'Benchmark' } })
    expect(requestTargetsUnservable([target], 1)).toBe(null)
    const s = runtimeRequestSupply([{ target }], BARS, { tf: 'D', newestBarIsForming: false })
    expect(s.refusal).toBeFalsy()
    expect([...s.supply[0].index].every((i) => i === -1)).toBe(true)
  })
})

describe('the setting itself', () => {
  it('is offered on load by its title, at the author\'s symbol, and never stored', () => {
    const { b, d } = doc(ONE)
    expect(d.inputs.find((i) => i.key === 'sym')).toMatchObject({ type: 'string', default: 'NSE:NIFTY', label: 'Benchmark', symbol: true, fromSymbol: 'sym' })
    expect(JSON.stringify(stripParamInputs(d))).toBe(JSON.stringify(b.definition))
    expect(projectMemberDocument(d).inputs.filter((i) => i.key === 'sym')).toHaveLength(1)
  })
  it('a chosen symbol is fetched, one UCT does not hold is not, and at the defaults the document asks for what it did', () => {
    const { d } = doc(ONE)
    expect(fetched(d, { sym: 'NASDAQ:MSFT' })).toEqual(['MSFT'])
    expect(fetched(d, { sym: 'TSX:RY' })).toEqual([])
    expect(instanceDocumentForFetch(d, { inputs: {} })).toBe(d)
    expect(instanceDocumentForFetch(d, { inputs: { sym: 'NSE:NIFTY' } })).toBe(d)
    // the same choice is the same document, so nothing downstream is worked out twice
    expect(instanceDocumentForFetch(d, { inputs: { sym: 'NASDAQ:MSFT' } })).toBe(instanceDocumentForFetch(d, { inputs: { sym: 'NASDAQ:MSFT' } }))
  })
  it('a symbol behind a switch that was off is fetched once a setting moves; a menu of words never is', () => {
    const { d } = doc(script('u = input.symbol("NSE:NIFTY")', 'plot(request.security(u, "D", close))', 'use = input.bool(false)', 's = input.symbol("NASDAQ:MSFT")', 'ma = input.string("EMA", options = ["EMA", "SMA"])',
      'plot(request.security(use ? s : syminfo.tickerid, "D", close))', 'plot(ma == "EMA" ? 1 : 0)'))
    expect(fetched(d, {})).toEqual([])
    expect(fetched(d, { use: true })).toEqual(['MSFT'])
    expect(fetched(d, { ma: 'SMA' })).toEqual(['MSFT'])
  })
  it('one that starts empty is the chart\'s own symbol, and the symbol chosen for it is fetched', () => {
    const { d } = doc(ONE.replace('plot(close + n * 0, "own")', 'e = input.symbol("", "Compare")\nplot(request.security(e, "D", close) + n * 0, "own")'))
    expect(d.inputs.find((i) => i.key === 'e')).toMatchObject({ default: '', symbol: true })
    expect(fetched(d, {})).toEqual([])
    expect(fetched(d, { e: 'NASDAQ:MSFT' })).toEqual(['MSFT'])
  })
  it('the run draws the chosen symbol', () => {
    const { d } = doc(ONE)
    expect(d).not.toBe(null)
    const src = ONE.replace('NSE:NIFTY', 'NASDAQ:AAPL')
    const at = (inputs) => paste(src, { bars: BARS, supply: { AAPL, MSFT }, inputs, exchangeOf: () => 'NASDAQ' })
    const own = at({})
    expect(own.asked).toEqual(['AAPL'])
    const last = (b) => (b.at(-1).c + b.at(-2).c) / 2
    expect(own.plots[0].at(-1)).toBeCloseTo(last(AAPL), 9)
    // and at the member's: the same installed document, handed what the chart fetches for that choice
    const inputs = { sym: 'NASDAQ:MSFT' }
    const secondary = new Map(fetched(own.def, inputs).map((k) => [k, { bars: { AAPL, MSFT }[k], status: 'available', newestBarIsForming: false }]))
    const cols = computeFor(own.def, BARS, inputs, { tf: 'D', newestBarIsForming: false, historyFromListing: true, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' },
      secondary, exchangeOf: () => 'NASDAQ' })
    expect(Array.from(cols[Object.keys(cols)[0]]).at(-1)).toBeCloseTo(last(MSFT), 9)
  })
})

describe('a screener: its table comes from the run, so the whole script is drawn by it and its symbols can be chosen', () => {
  const SCREEN = script('s1 = input.symbol("OANDA:XAUUSD", "1")', 's2 = input.symbol("NASDAQ:AAPL", "2")',
    'f(s) => request.security(s, timeframe.period, [close, ta.sma(close, 3)])', '[c1, m1] = f(s1)', '[c2, m2] = f(s2)',
    'var t = table.new(position.top_right, 2, 2)', 'if barstate.islast',
    '    table.cell(t, 0, 0, s1), table.cell(t, 1, 0, str.tostring(c1))', '    table.cell(t, 0, 1, s2), table.cell(t, 1, 1, str.tostring(c2))')
  it('both symbols are settings, whether UCT holds the one it starts on or not', () => {
    // (the symbol it came with stays asked for: one series too many is never a wrong value)
    for (const [source, more] of [[SCREEN, []], [SCREEN.replace('OANDA:XAUUSD', 'NASDAQ:MSFT'), ['MSFT']]]) {
      const { b, d } = doc(source)
      expect(b.definition.compute.kind).toBe('runtime')
      expect(b.definition.compute.objects).toBe(true)
      expect(b.costRoute.moved).toBe(true)
      expect(d.inputs.filter((i) => i.symbol).map((i) => i.label)).toEqual(['1', '2'])
      expect(fetched(d, { s1: 'NYSE:RDDT' })).toEqual(['AAPL', ...more, 'RDDT'])
    }
  })
  it('a script with no symbol setting stays where it was', () => {
    const { b } = doc(SCREEN.replace(/input\.symbol\(("[^"]*"), "\d"\)/g, '$1').replace('OANDA:XAUUSD', 'NASDAQ:MSFT'))
    expect(b.definition.compute.kind).toBe('ast')
  })
})
