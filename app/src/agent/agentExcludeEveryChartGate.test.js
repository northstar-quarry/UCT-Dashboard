// AUDIT-1 (12-02) — THE EXCLUSION GATE over EVERY op family. spatialCheck.withoutExcludedCharts is the ONE gate useAgent's execute
// runs for every card and every apply on every path (instant, model, a resumed question, an approved card, a follow-up — #988).
// It used to start at TWO charts: on a board whose only chart is NVDA, "all charts except NVDA" let a plan writing NVDA through.
// GENERATED over every registered capability that writes a chart (its target kind lists entries that land on a chart:
// chartLanding.chartsLandedOn — indicators, timeframe / scale / type / symbol, drawings, chart settings, alerts on a chart, …):
// an op on an entry that lands on the excluded chart is DROPPED (and `nothingLeft` when the words exclude every chart there is);
// an op landing only on a chart the words keep is kept. No list of actions: the registry is walked. Pure (the state fixture host).
import { describe, it, expect, beforeAll } from 'vitest'
import { registerBuiltins } from './builtins'
import { allCapabilityNames, getCapability, getTargetKind } from './capabilities'
import { withoutExcludedCharts, excludedCharts } from './spatialCheck'
import { chartsLandedOn } from './chartLanding'
import { stateFixture } from './__fixtures__/stateBoard'
import { buildDrawingSource } from './host'
import { makeBoard } from './__fixtures__/board'
import { bareSettings } from './testing/panelHarness'

registerBuiltins()

// the state fixture: c1 = SPY, c2 = NVDA (+ drawings on both symbols, layouts, watchlists …); `oneChart` keeps the NVDA chart only
function hostOf(oneChart) {
  const { host } = stateFixture()
  if (!oneChart) return host
  const base = host.charts
  const charts = { ...base, list: () => base.list().filter(c => c.symbol === 'NVDA') }
  return { ...host, charts, drawings: buildDrawingSource(charts) }
}
const NVDA_WORDS = ['all charts except NVDA', 'every chart but NVDA', 'the charts other than NVDA', 'every chart except the NVDA one']
// every (capability, entry) whose write lands on a chart — walked from the registry, never listed
function chartWrites(host) {
  const charts = host.charts.list()
  const out = []
  for (const name of allCapabilityNames()) {
    const cap = getCapability(name)
    const kind = cap && !cap.query ? getTargetKind(cap.target) : null
    if (!kind) continue
    let list = []
    try { list = kind.list(host) || [] } catch { list = [] }
    for (const snap of list) {
      let landed = null
      try { landed = chartsLandedOn(cap, kind, snap, charts) } catch { landed = null }
      if (!landed || landed.unknown || !landed.size) continue
      out.push({ name, ref: snap.ref, landed: [...landed] })
    }
  }
  return out
}
const nvdaRef = (host) => host.charts.list().find(c => c.symbol === 'NVDA').ref

describe('the exclusion gate — every chart-writing op family', () => {
  let fams
  beforeAll(() => { fams = new Set(chartWrites(hostOf(false)).map(w => w.name.split('.')[0])) })
  it('the walk reaches every chart-writing family (indicators, chart, drawings …) — a dead walk would pass vacuously', () => {
    for (const f of ['indicator', 'indicatorStyle', 'chart', 'chartSetup', 'drawing', 'pane', 'volume']) expect([...fams]).toContain(f)
    expect(chartWrites(hostOf(false)).length).toBeGreaterThan(30)
  })
  for (const one of [true, false]) {
    for (const words of NVDA_WORDS) {
      it(`${one ? 'ONE chart (NVDA)' : 'SPY + NVDA'} · "${words}": every op landing on NVDA is dropped${one ? ', nothing left' : ''}; an op only on SPY is kept`, () => {
        const host = hostOf(one)
        const n = nvdaRef(host)
        const writes = chartWrites(host)
        const onN = writes.filter(w => w.landed.includes(n))
        expect(onN.length).toBeGreaterThan(10)
        const text = `switch ${words} to weekly`
        const kept = []
        for (const w of onN) {
          const g = withoutExcludedCharts([{ action: w.name, target: w.ref, args: {} }], [text], { host, getTargetKind, getCapability })
          if (g.dropped !== 1 || g.ops.length) kept.push(`${w.name} ${w.ref}`)
          if (one) expect(g.nothingLeft, `${w.name} ${w.ref}`).toBe(true)
        }
        expect(kept).toEqual([])
        if (!one) {
          const onlyS = writes.filter(w => !w.landed.includes(n))
          expect(onlyS.length).toBeGreaterThan(10)
          for (const w of onlyS) {
            const g = withoutExcludedCharts([{ action: w.name, target: w.ref, args: {} }], [text], { host, getTargetKind, getCapability })
            expect(g.dropped, `${w.name} ${w.ref}`).toBe(0)
          }
          // a plan writing BOTH: the NVDA ops dropped, the SPY ones kept (the gate's partial behaviour: the rest only PROPOSED)
          const both = [...onN.slice(0, 3), ...onlyS.slice(0, 3)].map(w => ({ action: w.name, target: w.ref, args: {} }))
          const g = withoutExcludedCharts(both, [text], { host, getTargetKind, getCapability })
          expect(g.dropped).toBe(3)
          expect(g.ops).toHaveLength(3)
          expect(g.nothingLeft).toBe(false)
        }
      })
    }
  }
  // false positives: words with "but / other than / except" that exclude NO chart leave every op as it is, on either board
  const NEGATIVES = ['switch NVDA to anything but bars', 'other than that, add RSI', 'add RSI, but first switch to weekly', 'switch to weekly but keep the RSI',
    'add RSI but not the MACD', 'add every indicator except MACD', 'switch to weekly except on Fridays', 'show all but the last 5 bars', 'nothing but the 20 EMA on NVDA']
  for (const one of [true, false]) {
    it.each(NEGATIVES)(`${one ? 'ONE chart' : 'SPY + NVDA'} · negative "%s": excludes no chart — nothing dropped`, (text) => {
      const host = hostOf(one)
      const n = nvdaRef(host)
      for (const w of chartWrites(host).filter(x => x.landed.includes(n)).slice(0, 25)) {
        expect(withoutExcludedCharts([{ action: w.name, target: w.ref, args: {} }], [text], { host, getTargetKind, getCapability }).dropped, `${w.name}`).toBe(0)
      }
    })
  }
})

// ── the reader: a ticker set aside from a SET of charts is excluded even when the set's change is a new symbol ("to AAPL") ──
// spatialCheck setExcepted (AUDIT-1, 12-02): "<set> <cue> NVDA to AAPL" read as "NVDA to AAPL" (NVDA changed, so never excluded)
// and the excluded chart was re-symboled. Generated: set nouns × cues × verbs; negatives: NVDA itself the changed chart.
describe('excludedCharts — a ticker a set sets aside is excluded, even with a new symbol after it', () => {
  const B1 = [{ ref: 'n', symbol: 'NVDA', position: null }]
  const B2 = [{ ref: 's', symbol: 'SPY', position: 'left' }, { ref: 'n', symbol: 'NVDA', position: 'right' }]
  const SETN = ['every chart', 'all charts', 'all my charts', 'the charts', 'everything', 'each chart']
  const CUES = ['except', 'except for', 'but', 'but not', 'other than', 'apart from', 'excluding', 'save for', 'besides', 'minus']
  const VERBS = ['change', 'switch', 'set']
  it.each(SETN.flatMap(n => CUES.map(c => [n, c])))('"<verb> %s %s NVDA to AAPL" → NVDA excluded (one- and two-chart boards)', (n, c) => {
    for (const v of VERBS) {
      const t = `${v} ${n} ${c} NVDA to AAPL`
      expect([...excludedCharts(t, B1, null)], t).toEqual(['n'])
      expect([...excludedCharts(t, B2, null)], t).toEqual(['n'])
    }
  })
  it.each(['change NVDA to AAPL', 'AAPL instead of NVDA', 'put AAPL in place of NVDA', 'switch NVDA to AAPL and every chart to weekly', 'change all charts to AAPL'])('negative "%s": NVDA is the chart changed (or no exclusion) — not excluded', (t) => {
    expect([...excludedCharts(t, B2, null)]).toEqual([])
  })
})

// ── the board at each op, read as the EXECUTOR plans it (review, #3706): a change only the executor's env can read —
// chartSetup.copyLook reads the other chart through env.peer — makes NVDA a bars chart; the later op on "every chart except the bars
// ones" must then be dropped. Read with a raw snapshot and no env the copy cannot be read (and, before the fail-closed rule, the later
// op ran on the pre-run reading). Pure: the gate alone, on a board whose SPY chart is bars.
describe('the board at each op — through the executor env (copyLook)', () => {
  const board = () => {
    const ws = [['NVDA', bareSettings()], ['SPY', { ...bareSettings(), chartType: 'bars' }]].map(([, settings], i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings } }))
    return makeBoard(ws, { 'N:w0': 'NVDA', 'N:w1': 'SPY' }).host
  }
  it.each([['to weekly', { action: 'chart.setTimeframe', args: { timeframe: 'W' } }], ['on a log scale', { action: 'chart.setScale', args: { scale: 'log' } }]])('"make the NVDA chart look like the SPY one, then put every chart except the bars ones %s": the later op on NVDA is dropped', (tail, later) => {
    const host = board()
    const text = `make the NVDA chart look like the SPY one, then put every chart except the bars ones ${tail}`
    const ops = [{ action: 'chartSetup.copyLook', target: 'w0', args: { from: 'w1' } }, { ...later, target: 'w0' }]
    const g = withoutExcludedCharts(ops, [text], { host, getTargetKind, getCapability })
    expect(g.ops.map(o => o.action)).toEqual(['chartSetup.copyLook'])
    expect(g.dropped).toBe(1)
  })
})
