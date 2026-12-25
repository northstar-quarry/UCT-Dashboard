// app/src/components/chart/engine/lowerTfClosesOnly.test.js
//
// ─── ⭐⭐⭐ "CLOSES ONLY" (2026-12-22): WHAT THE LOWER-TIMEFRAME GATE SERVES ONCE IT IS ON ──────────────────────────────
//
// Our intraday bars were compared with TradingView's (docs/pine/evidence/lower-tf-closes-only-2026-12-22.md). Their
// closes are good enough at 15, 60 and 240 minutes; their opens, highs, lows and volumes are not, 5 has its own switch,
// and 1 and 30 are refused. The rule itself is graded by `vendorHarness.c41LowerTfServe.test.js`; this file is the scope.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { translatePine } from './ast/pine.js'
import { TABLE } from './ast/parse.js'
import { interpret, lowerTfMask } from './ast/interpret.js'
import { LOWER_TF_REFUSAL as R, lowerTfWindowsOf, resolveLowerTf } from './lowerTf.js'
import { lowerTfSeriesUnproven } from './lowerTfProven.js'
import { lowerTf5ServingFlag } from './lowerTfGate.js'
import { registerLowerTf5Gate, lowerTf5ServingEnabled } from './lowerTfServing.js'
import { memberDoorStateVersion } from '../builder/memberPane/memberDoorImage.js'
import { runOurSide } from './__tests__/vendorHarness/ourSide'

vi.setConfig({ testTimeout: 300000 })
const HOST = { strict: true }
const pine = (lines) => ['//@version=6', 'indicator("closes only")', ...lines].join('\n')
const read = (expr, code = '60', opts = HOST) => translatePine(pine([`plot(request.security(syminfo.tickerid, "${code}", ${expr}))`]), opts)
const why = (t) => { expect(t.ok).toBe(false); return t.refusal.message }

beforeEach(() => {
  vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1')
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
})
afterEach(() => vi.unstubAllEnvs())

describe('served: `close`, and what is computed from it alone', () => {
  for (const expr of ['close', 'close[1]', '(close - close[1]) / close[1] * 100', 'close > close[1] ? 1 : 0', 'ta.ema(close, 9)',
    'ta.sma(close, 20)', 'ta.rsi(close, 14)', 'ta.highest(close, 5)', 'math.max(close, close[1])', 'nz(ta.sma(close, 3), close)',
    'ta.stdev(close, 20)', 'ta.crossover(close, ta.sma(close, 5)) ? 1 : 0']) {
    it(expr, () => {
      const t = read(expr)
      expect(t.ok, t.refusal && t.refusal.message).toBe(true)
      expect(t.lowerTf).toEqual(['60'])
      expect(JSON.stringify(t.outputs)).toContain('"ltf"')
    })
  }

  it('at 15, 60 and 240, on a daily and on a weekly chart', () => {
    for (const basePeriod of ['D', 'W']) for (const code of ['15', '60', '240']) expect(read('close', code, { ...HOST, basePeriod }).lowerTf, `${code} on ${basePeriod}`).toEqual([code])
  })
})

describe('refused by name, with the series that is not yet good enough', () => {
  const NOT_YET = 'not yet good enough'
  const CASES = {
    open: ['open'], high: ['high'], low: ['low'],
    hl2: ['high', 'low'], hlc3: ['high', 'low'], ohlc4: ['open', 'high', 'low'], hlcc4: ['high', 'low'],
    'ta.tr': ['high', 'low'], 'ta.tr(true)': ['high', 'low'], 'ta.atr(14)': ['high', 'low'],
    'ta.stoch(close, high, low, 14)': ['high', 'low'], 'ta.cci(hlc3, 20)': ['high', 'low'],
    'ta.sma(close, 5) + ta.highest(high, 5)': ['high'], 'close > open ? 1 : 0': ['open'], 'ta.wpr(14)': ['high', 'low'],
    'close - low[1]': ['low'],
  }
  for (const [expr, series] of Object.entries(CASES)) {
    it(`${expr}: ${series.join(', ')}`, () => {
      const m = why(read(expr))
      expect(m).toContain(R.SERIES_UNPROVEN)
      expect(m).toContain(`reads ${series.map((s) => `\`${s}\``).join(', ')}, which is ${NOT_YET}`)
    })
  }

  it('volume, and what reads it without saying so, keep the definition refusal', () => {
    for (const expr of ['volume', 'ta.vwap', 'ta.vwap(close)', 'ta.mfi(hlc3, 14)', 'ta.obv']) expect(why(read(expr)), expr).toContain('lower-tf:')
    for (const expr of ['volume', 'ta.vwap', 'ta.mfi(hlc3, 14)']) expect(why(read(expr)), expr).toContain(R.VOLUME_DEFINITION)
  })

  it('a clock value is not a close either', () => {
    expect(why(read('time'))).toContain(`${R.SERIES_UNPROVEN}: the expression read at \`60\`, below this chart's timeframe, reads \`time\``)
  })
})

describe('a name is what it is bound to', () => {
  const bound = (lines) => translatePine(pine(lines), HOST)
  it('a variable, a variable of a variable, and a tuple element', () => {
    expect(why(bound(['a = high', 'b = a', 'plot(request.security(syminfo.tickerid, "60", b))']))).toContain('reads `high`')
    expect(why(bound(['[a, b] = request.security(syminfo.tickerid, "60", [close, low])', 'plot(b)']))).toContain('reads `low`')
    expect(bound(['a = close', 'b = a', 'plot(request.security(syminfo.tickerid, "60", b))']).ok).toBe(true)
  })
  it('a function parameter, and what the function itself reads', () => {
    const f = 'f(src) => ta.sma(src, 3)'
    expect(why(bound([f, 'plot(request.security(syminfo.tickerid, "60", f(hl2)))']))).toContain('reads `high`, `low`')
    expect(bound([f, 'plot(request.security(syminfo.tickerid, "60", f(close)))']).ok).toBe(true)
    expect(why(bound(['g(n) => ta.sma(close, n) - open', 'plot(request.security(syminfo.tickerid, "60", g(3)))']))).toContain('reads `open`')
    expect(why(bound(['h(src) => request.security(syminfo.tickerid, "60", src)', 'plot(h(low))']))).toContain('reads `low`')
  })
  it('a parameter that carries the name `close` is what it is given, not the close', () => {
    expect(why(bound(['f(close) => close * 2', 'plot(request.security(syminfo.tickerid, "60", f(high)))']))).toContain('reads `high`')
  })
  it('a source input is its default', () => {
    expect(why(bound(['s = input.source(hl2, "Source")', 'plot(request.security(syminfo.tickerid, "60", ta.ema(s, 9)))']))).toContain('lower-tf:')
  })
})

describe('the check fails closed on the tree itself', () => {
  const S = (name) => ({ type: 'series', name })
  const call = (name, ...args) => ({ type: 'call', name, args })
  const N = { type: 'num', value: 3 }
  it('every function of the table that reads the bars itself is refused, and every placeholder', () => {
    const readers = Object.keys(TABLE.functions).filter((k) => TABLE.functions[k].reads !== undefined)
    expect(readers).toContain('bop')
    for (const k of [...readers, 'refusedArm', 'boolNaWithheld']) expect(lowerTfSeriesUnproven(call(k, S('close'), N)), k).toMatchObject({ what: `\`${k}\`` })
  })
  it('an unknown function, series, operator, node type, a call with nothing in it, and no tree at all', () => {
    for (const t of [call('later', S('close')), S('vix'), { type: 'op', name: '**', args: [S('close'), N] }, { type: 'textop', name: 'text_eq', args: [N] },
      call('sma'), call('sma', S('close'), null), undefined, 'close']) expect(lowerTfSeriesUnproven(t), JSON.stringify(t)).not.toBeNull()
    expect(lowerTfSeriesUnproven(call('sma', S('close'), N))).toBeNull()
  })
  it('a stored tree that reads another series is withheld on every bar where it is evaluated, `close` is not', () => {
    const intraday = [1, 2].map((k) => ({ t: k, o: 9, h: 9, l: 9, c: k, v: 9 }))
    const opts = { tf: 'D', lowerTf: { 60: { bars: intraday, groups: () => [[0], [1]] } } }
    const daily = [1, 2].map((t) => ({ t, o: 5, h: 5, l: 5, c: 5, v: 5 }))
    const ltf = (child) => ({ type: 'ltf', value: '60', args: [child] })
    expect([...interpret(ltf(S('close')), daily, {}, undefined, undefined, opts)]).toEqual([1, 2])
    expect([...lowerTfMask(ltf(S('close')), daily, opts)]).toEqual([0, 0])
    for (const s of ['open', 'high', 'low', 'volume']) {
      expect([...interpret(ltf(S(s)), daily, {}, undefined, undefined, opts)], s).toEqual([NaN, NaN])
      expect([...lowerTfMask(ltf(S(s)), daily, opts)], s).toEqual([1, 1])
    }
  })
})

describe('which timeframes, and what is fetched', () => {
  const def = (codes) => ({ meta: { lowerTf: codes } })
  it('1 stays refused whatever is switched on, 5 without its own switch, and nothing is fetched for them; 30 is built from 15', () => {
    vi.stubEnv('VITE_PINE_LOWER_TF_5_ENABLED', '1')
    for (const code of ['1', '3']) expect(why(read('close', code)), code).toContain(R.STORE_UNMEASURED)
    expect(lowerTfWindowsOf(def(['1', '3']), 'D', 100)).toEqual([])
    expect(read('close', '30').ok).toBe(true)
    vi.stubEnv('VITE_PINE_LOWER_TF_5_ENABLED', '')
    expect(why(read('close', '5'))).toContain('rounded to a whole cent')
    expect(lowerTfWindowsOf(def(['1', '5', '30', '60']), 'D', 100).map((w) => w.tf)).toEqual(['15'])
    expect(resolveLowerTf(def(['5']), { tf: 'D', lowerTf: new Map() }).refused[0].refusal).toBe(R.STORE_UNMEASURED)
  })
  it('5: only "1" opens its switch, it opens nothing on its own, and it serves closes only', () => {
    for (const v of [undefined, '', '0', 'true']) expect(lowerTf5ServingFlag({ VITE_PINE_LOWER_TF_5_ENABLED: v })).toBe(false)
    expect(lowerTf5ServingFlag(null)).toBe(false)
    const before = memberDoorStateVersion()
    vi.stubEnv('VITE_PINE_LOWER_TF_5_ENABLED', '1')
    expect(memberDoorStateVersion()).not.toBe(before)
    expect(read('close', '5').lowerTf).toEqual(['5'])
    expect(why(read('high', '5'))).toContain('reads `high`')
    vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '')
    expect(why(read('close', '5'))).toContain('have not been measured against TradingView')
  })
  it('a host that never opened the door serves no 5-minute read', () => {
    registerLowerTf5Gate(null)
    try { expect(lowerTf5ServingEnabled()).toBe(false) } finally { registerLowerTf5Gate(() => lowerTf5ServingFlag()) }
  })
  it('with the gate off every read keeps the refusal it had, the series is never asked', () => {
    vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '')
    for (const expr of ['close', 'high', 'volume']) expect(why(read(expr)), expr).toContain(R.STORE_UNMEASURED)
  })
})

describe('through the member door, on TradingView\'s own bars', () => {
  it('ema-ribbon reads closes only: its 15m / 1H / 4H rows and bias cells are TradingView\'s, all 48', () => {
    const cap = JSON.parse(fs.readFileSync(path.join(process.cwd(), '..', 'tests/fixtures/vendor/harness', 'ema-ribbon-trend-filter-strixedge-rddt-1d-2026-09-28.json'), 'utf8'))
    const ours = runOurSide(cap)
    for (const code of ['15', '60', '240']) expect(ours.notes).toContain(`lower timeframe ${code}: served`)
    expect([...ours.objects.texts.tableCells].sort()).toEqual(cap.objects.records.tableCells.map((c) => c.t).sort())
  })
})
