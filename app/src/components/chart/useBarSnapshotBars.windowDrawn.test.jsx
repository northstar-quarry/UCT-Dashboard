// ⚡ (2026-12-26, R4; review of #6571 F1/F4) A CHART AT A DATE ASKS ITS WINDOW BY THE DRAWN ROWS ITS VIEW NEEDS, raised by
// its studies' lookback (`_windowLookback`, windowLookback chartWindowLookback), and a window that already holds them
// stands for the read (`_subDepth`): the subscription keeps the view's own depth, never the held rows' shallower one
// (whose read would then land fewer drawn rows than the view draws).
//   W1 held rows that hold the view's drawn rows (a trimmed landing): the subscription's depth is the view's own read
//   W2 CONTROL held rows short of them: never more than they hold (as before)
//   W3 the drawn rows asked: the view's, raised past the 400 rows by a study that reads further, NO_TRIM unnamed
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshotBars } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { memClear } from '../../utils/barsMemCache'
import { windowReadRows, windowDrawnRows } from '../../data/barStore/coverRows'
import { NO_TRIM } from '../../data/barStore/windowLookback'
import { rowsLeftOfDate } from './paintLog'
import { etMidnightEpoch } from '../../data/historyLake/adjust'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

beforeEach(() => {
  _resetBarStoreForTests()
  memClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})

function params(over = {}) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'CUTX', resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
    ...over,
  }
}
const WIDTH = 7019
const TO = Date.UTC(2024, 4, 28, 12) / 1000
const at = { anchorDate: '2024-05-28', anchorWidth: WIDTH, viewWindow: { to: TO } }
const KEY = 'CUTX_5@to=1716897600'
/** `n` regular-hours 5m rows ending 2024-05-28 (every row drawn) */
function rthRows(n) {
  const out = []
  for (let d = new Date('2024-05-28T12:00:00Z'); out.length < n; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
    const m0 = etMidnightEpoch(d.toISOString().slice(0, 10))
    const day = []
    for (let t = m0 + 9.5 * 3600; t < m0 + 16 * 3600; t += 300) day.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
    out.unshift(...day)
  }
  return out.slice(-n)
}
const hold = (n) => {
  const st = getBarStore()
  act(() => { st.registry.dispatch(KEY, { key: KEY, gen: st.getSnapshot(KEY).gen, type: 'rest-full', payload: { ticker: 'CUTX', tf: '5', bars: rthRows(n) } }) })
  return st.peek(KEY).bars.length
}
const asked = (over) => {
  const sub = vi.spyOn(getBarStore(), 'subscribe')
  renderHook((p) => useBarSnapshotBars(p), { initialProps: params({ ...at, ...over }) })
  const call = sub.mock.calls.find(([k]) => k === KEY)
  return { depth: call?.[2]?.depth, drawn: call?.[2]?.drawn }
}

describe('a dated window held as the drawn rows its view needs', () => {
  const need = rowsLeftOfDate(WIDTH)
  const view = windowReadRows(need)
  const drawn = windowDrawnRows(need)
  it('W1 held rows holding the view\'s drawn rows: the view\'s own depth', () => {
    const held = hold(drawn + 600)   // (the store drops a holiday's rows: Memorial Day)
    expect(held, 'NON-VACUITY: it holds the drawn rows').toBeGreaterThanOrEqual(drawn)
    expect(held, 'NON-VACUITY: a trimmed landing, under the view\'s read').toBeLessThan(view)
    expect(Math.floor(held / 1000) * 1000, 'NON-VACUITY: the held rows\' step is shallower').toBeLessThan(view)
    expect(asked({ _windowLookback: 200 }).depth).toBe(view)
  })
  it('W2 CONTROL held rows short of them: never more than they hold', () => {
    const held = hold(drawn - 1500)
    expect(asked({ _windowLookback: 200 }).depth).toBe(Math.floor(held / 1000) * 1000)
  })
  it('W1b a chart whose studies read further (drawn raised past what is held): as W2', () => {
    const held = hold(drawn + 600)
    expect(held).toBeGreaterThanOrEqual(drawn)
    expect(asked({ _windowLookback: 1800 }).depth).toBe(Math.floor(held / 1000) * 1000)
  })
  it('W3 the drawn rows asked: the view\'s, raised by a study reading past the 400 rows; unnamed: NO_TRIM', () => {
    expect(asked({ _windowLookback: 200 }).drawn).toBe(drawn)
    _resetBarStoreForTests()
    expect(asked({ _windowLookback: 1800 }).drawn).toBe(drawn + 1400)
    _resetBarStoreForTests()
    expect(asked({}).drawn).toBe(NO_TRIM)
  })
})

describe('wiring (review of #6571, F1): every asker raises the drawn rows by the lookback', () => {
  const src = (rel) => readFileSync(join(process.cwd(), rel), 'utf8')
  it('StockChart hands its own studies\' lookback to the hook, and registers it for the page while mounted', () => {
    const s = src('src/components/StockChart.jsx')
    expect(s).toContain('const _windowLookback = useMemo(() => chartWindowLookback(cs), [cs])')
    expect(s).toContain('useEffect(() => setChartLookback(_lookbackId, _windowLookback), [_lookbackId, _windowLookback])')
    expect(s).toMatch(/\} = useChartBars\(\{[^}]*?\r?\n {4}_windowLookback,\r?\n/)
  })
  it('the switch\'s prepare uses the page\'s', () => {
    expect(src('src/data/barStore/prefetch.js')).toContain('drawnWithLookback(windowDrawnRows(need, extOf(showExtended)), pageWindowLookback())')
  })
})
