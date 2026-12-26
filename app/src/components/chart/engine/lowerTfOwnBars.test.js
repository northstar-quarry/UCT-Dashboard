// app/src/components/chart/engine/lowerTfOwnBars.test.js
//
// ─── ⭐⭐⭐ ENGINE 155: WHAT THE LOWER-TIMEFRAME GATE SERVES ONCE IT IS ON ───────────────────────────────────────────────
//
// The owner's ruling of 2026-12-25: our own intraday bars, every price, the volume and every length. ("Closes only", 2026-12-22, and the
// odd-lot ruling of 2026-11-26 came before it; what differs is in docs/pine/evidence/lower-tf-closes-only-2026-12-22.md.) The rule itself
// is graded by `vendorHarness.c41LowerTfServe.test.js`; this file is the scope.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { translatePine } from './ast/pine.js'
import { interpret, lowerTfMask } from './ast/interpret.js'
import { LOWER_TF_REFUSAL as R, lowerTfWindowsOf, lowerTfWindowsNeeded, lowerTfSignature, lowerTfCodesFor } from './lowerTf.js'
import { lowerTfSeriesUnproven } from './lowerTfProven.js'
import { lowerTfOfRun } from '../builder/memberPane/memberPaneDefinition.js'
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

describe('served: every price, the volume, the bar\'s own clock, and what is computed from them', () => {
  for (const expr of ['close', 'close[1]', '(close - close[1]) / close[1] * 100', 'close > close[1] ? 1 : 0', 'ta.ema(close, 9)',
    'ta.sma(close, 20)', 'ta.rsi(close, 14)', 'ta.highest(close, 5)', 'math.max(close, close[1])', 'nz(ta.sma(close, 3), close)',
    'ta.stdev(close, 20)', 'ta.crossover(close, ta.sma(close, 5)) ? 1 : 0',
    'open', 'high', 'low', 'volume', 'time', 'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'ta.tr', 'ta.tr(true)', 'ta.atr(14)', 'ta.stoch(close, high, low, 14)', 'ta.cci(hlc3, 20)',
    'ta.wpr(14)', 'close > open ? 1 : 0', 'close - low[1]', 'ta.sma(volume, 5)', 'ta.mfi(hlc3, 14)', 'ta.vwap']) {
    it(expr, () => {
      const t = read(expr)
      expect(t.ok, t.refusal && t.refusal.message).toBe(true)
      expect(t.lowerTf).toEqual(['60'])
      expect(JSON.stringify(t.outputs)).toContain('"ltf"')
    })
  }

  it('at 1, 5, 15, 30, 60 and 240, on a daily and on a weekly chart', () => {
    for (const basePeriod of ['D', 'W']) for (const code of ['1', '5', '15', '30', '60', '240']) expect(read('close', code, { ...HOST, basePeriod }).lowerTf, `${code} on ${basePeriod}`).toEqual([code])
  })
})

describe('still refused by name', () => {
  it('a value that depends on where our bars start', () => {
    for (const expr of ['bar_index', 'ta.cum(volume)', 'ta.obv']) expect(why(read(expr)), expr).toContain(R.EXPRESSION)
  })
  it('a tree holding a value in place of one that could not be read, however deep, and no tree at all', () => {
    const S = (name) => ({ type: 'series', name })
    const call = (name, ...args) => ({ type: 'call', name, args })
    for (const k of ['refusedArm', 'boolNaWithheld']) expect(lowerTfSeriesUnproven(call('sma', call(k, S('close')))), k).toMatchObject({ what: `\`${k}\`` })
    for (const t of [undefined, 'close', call('sma', S('close'), null)]) expect(lowerTfSeriesUnproven(t), JSON.stringify(t)).not.toBeNull()
    expect(lowerTfSeriesUnproven(call('atr', S('high'), S('low'), S('close')))).toBeNull()
    const intraday = [1, 2].map((k) => ({ t: k, o: 6, h: 9, l: 5, c: k, v: 7 }))
    const opts = { tf: 'D', lowerTf: { 60: { bars: intraday, groups: () => [[0], [1]] } } }
    const daily = [1, 2].map((t) => ({ t, o: 4, h: 4, l: 4, c: 4, v: 4 }))
    const ltf = (child) => ({ type: 'ltf', value: '60', args: [child] })
    for (const [name, want] of [['close', [1, 2]], ['high', [9, 9]], ['volume', [7, 7]]]) {
      expect([...interpret(ltf(S(name)), daily, {}, undefined, undefined, opts)], name).toEqual(want)
      expect([...lowerTfMask(ltf(S(name)), daily, opts)], name).toEqual([0, 0])
    }
    expect([...lowerTfMask(ltf(call('refusedArm', { type: 'num', value: 1 })), daily, opts)]).toEqual([1, 1])
  })
  it('with the gate off, every read, and nothing is fetched', () => {
    vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '')
    for (const expr of ['close', 'high', 'volume']) expect(why(read(expr)), expr).toContain(R.STORE_UNMEASURED)
    expect(lowerTfWindowsOf({ meta: { lowerTf: ['60'] } }, 'D', 100)).toEqual([])
  })
})

describe('what a chart fetches', () => {
  const def = (meta, params = []) => ({ id: 'u', params, meta })
  it('one window for each length of the store\'s bars the codes are cut from', () => {
    expect(lowerTfWindowsOf(def({ lowerTf: ['1', '3', '5', '30', '60'] }), 'D', 100).map((w) => w.tf)).toEqual(['1', '5', '15'])
  })
  it('what a run reads: each list or read below the chart once, beside the translation\'s own', () => {
    const at = (code, more = {}) => ({ own: true, code, ...more })
    expect(lowerTfOfRun({ lowerTf: ['60'] }, [at('5', { list: true }), at('5', { list: true, pick: 'last' }), at('W'), at(null, { list: true }), null])).toEqual({ lowerTf: ['5', '60'], lowerTfBySetting: true })
    expect(lowerTfOfRun({}, [])).toEqual({})
    vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '')
    expect(lowerTfOfRun({}, [at('W')])).toEqual({})
  })
  it('and a timeframe the member picked in a setting, where the document says a setting may', () => {
    const run = def({ lowerTf: ['60'], lowerTfBySetting: true })
    expect(lowerTfCodesFor(run, { a: '5', b: 'D', c: 14, d: ' 1 ', e: '9999' })).toEqual(['1', '5', '60'])
    expect(lowerTfCodesFor(def({ lowerTf: ['60'] }), { a: '5' })).toEqual(['60'])
    const need = (inputs, hidden = false) => lowerTfWindowsNeeded([{ defId: 'u', inputs, hidden }], () => def({ lowerTfBySetting: true }), 'D', 100).map((w) => w.tf)
    expect([need({ a: '5' }), need({ a: 'W' }), need({ a: '5' }, true)]).toEqual([['5'], [], []])
  })
  it('a run is computed again when any of the bars in hand change', () => {
    const inHand = (c) => new Map([['5', { status: 'ready', bars: [{ t: 1, c }] }]])
    const run = def({ lowerTfBySetting: true })
    expect(lowerTfSignature(run, inHand(1))).not.toBe(lowerTfSignature(run, inHand(2)))
    expect(lowerTfSignature(run, null)).toBe('')
    expect(lowerTfSignature(def({}), inHand(1))).toBe('')
  })
})

describe('through the member door, on TradingView\'s own bars', () => {
  it('ema-ribbon: its 15m / 1H / 4H rows and bias cells are TradingView\'s, all 48', () => {
    const cap = JSON.parse(fs.readFileSync(path.join(process.cwd(), '..', 'tests/fixtures/vendor/harness', 'ema-ribbon-trend-filter-strixedge-rddt-1d-2026-09-28.json'), 'utf8'))
    const ours = runOurSide(cap)
    for (const code of ['15', '60', '240']) expect(ours.notes).toContain(`lower timeframe ${code}: served`)
    expect([...ours.objects.texts.tableCells].sort()).toEqual(cap.objects.records.tableCells.map((c) => c.t).sort())
  })
})
