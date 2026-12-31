// (2026-12-30) `bar.options()`: the options picture as it stands now, on the newest bar of any chart; and the current levels asked for
// because an indicator on the chart reads them.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { computeFor, columnErrors, runtimeRunPendingOf } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { FINANCIAL_KEY } from './pineFinancial'
import { currentLevelsNeeded } from './otherSymbols'
import { currentLevelsNeededBy, ensureChartSources } from './useSecondarySources'
import { clearFinancial, ensureFinancial, fetchFinancial, subscribeFinancial, LEVELS_MAX_AGE_MS } from './financialSupply'
import { optionsNowColumn, OPTIONS_READ, OPTIONS_NOW_KEY } from './jsLane/optionsNow'
import './jsLane/install.js'

const NOW = { asOf: 1767110400, spot: 102, callWall: 110, putWall: 90, zeroGamma: 101.5,
  strikes: [[90, 100, 900, 1e5, -5e6], [100, 700, 500, 2e6, -1e6], [110, 2000, 50, 9e6, -1e4]] }
const FIELD = { state: 'ok', current: true, now: NOW, points: [{ v: 110, publicAt: 1767110400 }] }
const docOf = (field, symbol = 'SPY') => ({ schema: 'uct.pine-financial/v1', symbol, state: 'ready', familyState: 'ok', refreshedAt: 1,
  fields: { 'UCT_OPTIONS_NOW:D': field } })
// a Saturday's look at Friday's five-minute bars: the session is over, the reading is not
const BARS = Array.from({ length: 60 }, (_, i) => ({ t: 1767000000000 + i * 300000, o: 100, h: 101, l: 99, c: 100, v: 1000 }))
const ctx = (entry, tf = '5') => ({ tf, symbol: { ticker: 'SPY', exchange: 'NYSE' }, newestBarIsForming: false, exchangeOf: () => null,
  secondary: new Map(entry ? [[FINANCIAL_KEY, entry]] : []) })
const ready = (field, symbol = 'SPY') => ({ status: 'available', financial: docOf(field, symbol), symbol, rev: '1' })
const SRC = `indicator({ pane: 'own', data: ['${OPTIONS_READ}'], outputs: { wall: { type: 'line' }, n: { type: 'line' }, net: { type: 'line' } },
  compute(bar) { const o = bar.options(); return o ? { wall: o.callWall, n: o.strikes.length, net: o.strikes[1].netGex } : { wall: null, n: null, net: null } } })`
const def = (source = SRC, data = [OPTIONS_READ]) => ({ id: 'u_opt', name: 'o', version: 1, meta: {},
  compute: { kind: 'script', fn: 'script:u_opt', rev: 1, source, data },
  outputs: ['wall', 'n', 'net'].map((key) => ({ key, type: 'line' })) })
const newest = (cols, k) => cols[k][cols[k].length - 1]

describe('bar.options()', () => {
  beforeAll(() => warmScriptLane())
  beforeEach(() => resetScriptColumns())

  it.each(['5', 'D', 'W'])('OP1 ⭐ the newest bar of a %s chart reads the walls and every strike; no earlier bar does', (tf) => {
    const bars = tf === '5' ? BARS : BARS.map((b, i) => ({ ...b, t: new Date(Date.UTC(2024, 0, 1 + 7 * i)).toISOString().slice(0, 10) }))
    const cols = computeFor(def(), bars, {}, ctx(ready(FIELD), tf))
    expect(columnErrors(cols)).toEqual({})
    expect([newest(cols, 'wall'), newest(cols, 'n'), newest(cols, 'net')]).toEqual([110, 3, 1e6])
    expect(Array.from(cols.wall).slice(0, -1).some(Number.isFinite)).toBe(false)
  })

  it('OP2 while the reading is on its way the run waits, never draws as if there were none', () => {
    for (const entry of [null, { status: 'loading' }, { status: 'pending' }, ready(FIELD, 'QQQ')]) {
      const cols = computeFor(def(), BARS, {}, ctx(entry))
      expect(runtimeRunPendingOf(def(), cols), JSON.stringify(entry && entry.status)).toBeTruthy()
    }
  })

  it('OP3 a symbol UCT has none for is a null, and the run still draws', () => {
    const cols = computeFor(def(), BARS, {}, ctx(ready({ state: 'none', points: [], why: 'thin' })))
    expect(columnErrors(cols)).toEqual({})
    expect(Number.isFinite(newest(cols, 'wall'))).toBe(false)
  })

  it('OP4 a program that reads it without listing it is told what to list', () => {
    const src = SRC.replace(`data: ['${OPTIONS_READ}'], `, '')
    const cols = computeFor(def(src, []), BARS, {}, ctx(ready(FIELD)))
    expect(columnErrors(cols).wall.message).toContain(`data: ['${OPTIONS_READ}']`)
  })

  it('OP5 the column is the server lane\'s own: newest first, the busiest strikes kept on a short chart', () => {
    const col = optionsNowColumn(NOW, 17)
    expect([col[16], col[15], col[11], col[10], col[5]]).toEqual([1767110400000, 102, 2, 100, 110])
    expect(optionsNowColumn(null, 3)).toEqual([null, null, null])
    expect(OPTIONS_NOW_KEY).toBe('EV-FOS-D0|now')
  })
})

describe('a current level is asked for because an indicator reads it', () => {
  beforeEach(() => { clearFinancial() })
  afterEach(() => { clearFinancial(); vi.useRealTimers() })

  it('LV1 ⭐ the groups are the ones the instances read, and none for a chart that reads no current level', () => {
    expect(currentLevelsNeeded(def())).toBe('gex')
    expect(currentLevelsNeeded(def(SRC, ['EV-FMX-D0', OPTIONS_READ, 'EV-FRV-Q0']))).toBe('gex,posn')
    expect(currentLevelsNeeded(def(SRC, ['EV-FRV-Q0', 'EV-FKC-D0']))).toBe('')            // a figure, and a wall AS RECORDED
    expect(currentLevelsNeeded(null)).toBe('')
    const a = def(), b = { ...def(SRC, ['EV-FMX-D0']), id: 'u_b' }
    const byId = { u_opt: a, u_b: b }
    expect(currentLevelsNeededBy([{ defId: 'u_b' }, { defId: 'u_opt' }, { defId: 'gone' }], (id) => byId[id])).toBe('gex,posn')
  })

  it('LV2 the request names them, beside the plain copy and never instead of it', async () => {
    const asked = []
    const fetcher = (url) => { asked.push(url); return Promise.resolve(docOf(FIELD)) }
    ensureChartSources([FINANCIAL_KEY], '5', 300, fetcher, 'SPY', 0, false, 'gex')
    ensureChartSources([FINANCIAL_KEY], '5', 300, fetcher, 'SPY')
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    expect(asked).toEqual(['/api/pine/financial/SPY?levels=gex', '/api/pine/financial/SPY'])
  })

  it('LV3 ⭐ a newer reading on its way leaves the last one drawn, and is asked for again in seconds', async () => {
    vi.useFakeTimers()
    let answer = docOf(FIELD), asked = 0
    const fetcher = () => { asked += 1; return Promise.resolve(answer) }
    await fetchFinancial('SPY', fetcher, 'gex')
    const told = vi.fn(); const off = subscribeFinancial(told, 'gex')
    vi.advanceTimersByTime(LEVELS_MAX_AGE_MS + 1)
    answer = { state: 'pending' }
    ensureFinancial('SPY', fetcher, 'gex')
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toBe(2)
    expect(ensureFinancial('SPY', fetcher, 'gex')).toMatchObject({ status: 'available', financial: docOf(FIELD) })
    expect(asked).toBe(2)
    answer = docOf({ ...FIELD, now: { ...NOW, asOf: 1767111000 } })
    await vi.advanceTimersByTimeAsync(5001)
    expect(told).toHaveBeenCalled()
    ensureFinancial('SPY', fetcher, 'gex')
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toBe(3)
    expect(ensureFinancial('SPY', fetcher, 'gex').rev).toBe('1|1767111000')
    off()
  })
})
