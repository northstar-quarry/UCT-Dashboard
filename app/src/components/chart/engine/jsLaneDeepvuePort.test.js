// ⭐⭐⭐ (2026-12-19, plan T1/T2) A PORTED DEEPVUE PROGRAM RUNS ON THE CHART, IN THE BROWSER'S OWN SANDBOX.
//
// The door ports a pasted Deepvue program with no model (`script_server_lane.port_deepvue`): one declarations line, the
// program verbatim (its container renamed `globalThis.__dvDef`), then `indicator(deepvue(...))`. The server proves the
// port in QuickJS (`tests/test_deepvue_layer.py`); this proves the CHART runs the same text: the stored definition's
// settings and plots are read off the program, its numbers are its own, a member's setting moves them, and a text
// setting is a text box. The program here is written for this test in Deepvue's documented API; none is copied.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript, storedInputOf } from '../builder/authoring/jsScriptAnswer.js'
import { fieldFromInput } from '../indicatorRegistry'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import './jsLane/install.js'

const BARS = []
for (let d = Date.parse('2025-06-02T00:00:00Z'), i = 0; BARS.length < 80; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd === 0 || wd === 6) continue
  const c = 100 + i * 0.4 + 5 * Math.sin(i / 6)
  BARS.push({ t: d / 1000, o: c - 0.3, h: c + 1.5, l: c - 1.2, c, v: 1000 + i })
  i += 1
}
const CTX = () => ({ tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null })
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))

// the shape `port_deepvue` writes (its declarations line, the program, the one indicator() call)
const PORTED = `// Deepvue indicator, run as written by UCT's Deepvue layer.
var __dvH = { name: "Mid band", pane: "price", timeframes: [], symbols: [], reqs: {  } };

globalThis.__dvDef = {
  name: 'Mid band', panel: 'overlay',
  params: {
    len: { type: 'number', default: 10, min: 1, step: 1, label: 'Length' },
    mode: { type: 'select', default: 'n', options: [{ label: 'Narrow', value: 'n' }, { label: 'Wide', value: 'w' }], label: 'Mode' },
    caption: { type: 'text', default: 'Mid', label: 'Caption' },
  },
  outputs: {
    mid: { type: 'line', color: 'darkorange', width: 2, dash: [4, 4], showPriceAxisLabel: false },
    up: { type: 'line', color: 'rgba(38,166,154,0.5)' },
    zone: { type: 'fill', between: ['mid', 'up'], colors: { above: '#26A69A33', below: '#EF535033' } },
  },
  compute(bar) {
    const p = bar.params
    const mid = bar.ta.sma('close', p.len)
    if (bar.isLast) bar.label(bar.index, bar.high, p.caption, { labelStyle: 'label_down', size: 11 })
    return { mid, up: Number.isFinite(mid) ? mid + (p.mode === 'w' ? 4 : 2) : null }
  },
};

indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
`

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

async function stored(source, id) {
  const ok = await checkJs(source, { bars: BARS })
  expect(ok).toMatchObject({ ok: true })
  return definitionFromScript({ source }, ok.meta, { id })
}
const sma = (n, i) => (i < n - 1 ? null : BARS.slice(i - n + 1, i + 1).reduce((s, b) => s + b.c, 0) / n)

describe('a ported Deepvue program on the chart', () => {
  it('⭐⭐⭐ stores the program\'s own settings and look, validates, and draws its own numbers', async () => {
    const d = await stored(PORTED, 'u_dvport')
    expect(validateDefinition(d).errors || []).toEqual([])
    expect(d.meta.name).toBe('Mid band')
    const byKey = Object.fromEntries(d.inputs.map((i) => [i.key, i]))
    expect(byKey.len).toMatchObject({ type: 'int', default: 10, label: 'Length' })
    expect(byKey.mode).toMatchObject({ type: 'enum', default: 'Narrow' })
    expect(byKey.caption).toMatchObject({ type: 'string', default: 'Mid', label: 'Caption' })
    const mid = d.plots.find((p) => p.key === 'mid')
    expect(mid).toMatchObject({ color: '#FF8C00', lineStyle: 'dashed', width: 2, lastValueVisible: false })
    const c = computeFor(d, BARS, {}, CTX())
    expect(columnErrors(c)).toEqual({})
    const got = vals(c.mid)
    BARS.forEach((_, i) => { if (sma(10, i) === null) expect(got[i]).toBe(null); else expect(Math.abs(got[i] - sma(10, i))).toBeLessThan(1e-9) })
  })

  it('⭐⭐ a member\'s setting moves it: a select hands the program its value, a length its number', async () => {
    const d = await stored(PORTED, 'u_dvport')
    const wide = computeFor(d, BARS, { mode: 'Wide', len: 5 }, CTX())
    expect(columnErrors(wide)).toEqual({})
    const i = BARS.length - 1
    expect(Math.abs(vals(wide.up)[i] - (sma(5, i) + 4))).toBeLessThan(1e-9)
  })

  it('⭐ a text setting is a text box holding the member\'s words', () => {
    const inp = storedInputOf('caption', { type: 'text', default: 'Breakout', label: 'Caption' })
    expect(inp).toMatchObject({ key: 'caption', type: 'string', default: 'Breakout', maxLength: 64 })
    expect(fieldFromInput(inp).type).toBe('text')
    // CONTROL: a text past the setting's length is not a text setting
    expect(storedInputOf('c', { type: 'text', default: 'x'.repeat(65) })).toBe(null)
  })
})

describe('a Deepvue program\'s drawings past the chart\'s cap', () => {
  // a label on every bar (more than the chart keeps at once) and a table of its own name: Volume Pro's shape
  const MANY = PORTED.replace("if (bar.isLast) bar.label(bar.index, bar.high, p.caption, { labelStyle: 'label_down', size: 11 })",
    "bar.label(bar.index, bar.high, 'v' + bar.index, { labelStyle: 'label_down' }); if (bar.isLast) bar.table('summary', 'top_right', 2, 1).cell(0, 0, 'Avg').cell(1, 0, '1.0M')")
  it('the oldest label gives way to its named table, as the labels give way to each other: the run is not refused', async () => {
    expect(MANY).not.toBe(PORTED)
    const bars = Array.from({ length: 700 }, (_, i) => ({ t: new Date(Date.UTC(2023, 0, 2) + i * 864e5).toISOString().slice(0, 10), o: 10, h: 11, l: 9, c: 10, v: 1 }))
    const d = await stored(MANY, 'u_dvcap')
    const c = computeFor(d, bars, {}, CTX())
    expect(columnErrors(c)).toEqual({})
    const live = runtimeObjectsOf(c).live
    expect(live.some((o) => o.family === 'table')).toBe(true)
    const labels = live.filter((o) => o.family === 'label').map((o) => o.props.text)
    expect(labels).toContain('v699')                                    // the newest stays
    expect(labels).not.toContain('v0')                                  // the oldest gave way
  })
})

describe('a Deepvue program\'s settings on each bar', () => {
  it('are its own: a program that writes to bar.params on one bar does not change the next bar\'s (resolved once a run)', async () => {
    const W = PORTED.replace("const mid = bar.ta.sma('close', p.len)",
      "const seen = p.len; if (bar.index === 5) p.len = 999; const mid = seen")
    expect(W).not.toBe(PORTED)
    const d = await stored(W, 'u_dvparams')
    const c = computeFor(d, BARS, {}, CTX())
    expect(columnErrors(c)).toEqual({})
    expect(Array.from(c.mid).slice(0, 10)).toEqual(Array(10).fill(10))
  })

  // ⭐⭐ (2026-12-21, deepvue-SKILL.md "Secondary symbols and timeframes") ANOTHER SYMBOL AT THE CHART'S OWN TIMEFRAME, AS
  // DEEPVUE ALIGNS IT: 'fill_forward' (the default) and 'raw' give a bar the other symbol has no bar for its last value;
  // 'none' leaves it missing. Read as 'none', a MarketSurge-style RS line (a 252-bar high of stock / SPY) went blank for
  // 252 bars after one missing SPY bar (scorecard, #130 on NVDA 5m).
  describe('another symbol\'s missing bar', () => {
    const prog = (gaps) => `// Deepvue indicator, run as written by UCT's Deepvue layer.
var __dvH = { name: "Ratio", pane: "new", timeframes: [], symbols: ["SPY"], reqs: { bench: { tf: "", sym: "SPY"${gaps ? `, gaps: "${gaps}"` : ''} } } };

globalThis.__dvDef = {
  name: 'Ratio', panel: 'new', params: {},
  outputs: { ratio: { type: 'line', color: 'teal' }, avg: { type: 'line', color: 'gray' } },
  resolve: () => ({ bench: { symbol: 'SPY'${gaps ? `, gaps: '${gaps}'` : ''} } }),
  compute: (bar) => {
    const b = bar.symbol('bench');
    return { ratio: bar.close / b.close, avg: b.ta.sma('close', 3) };
  },
};

indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
`
    const GAP = 40
    const spy = BARS.filter((_, i) => i !== GAP).map((b) => ({ ...b, c: 50 + (b.t % 7) }))
    const run = async (gaps) => {
      const src = prog(gaps)
      const ok = await checkJs(src, { bars: BARS })
      expect(ok.ok, JSON.stringify(ok)).toBe(true)
      const def = definitionFromScript({ source: src }, ok.meta, { id: `u_gap_${gaps || 'default'}` })
      const secondary = new Map([['SPY', { status: SOURCE_STATUS.AVAILABLE, bars: spy }]])
      return computeFor(def, BARS, {}, { ...CTX(), secondary })
    }

    it('fill_forward (the default) and raw carry its last value over the missing bar, and its .ta reads that series', async () => {
      for (const gaps of [null, 'raw']) {
        const c = await run(gaps)
        const carried = spy[GAP - 1].c
        expect(vals(c.ratio)[GAP]).toBeCloseTo(BARS[GAP].c / carried, 9)
        expect(vals(c.ratio)[GAP + 1]).toBeCloseTo(BARS[GAP + 1].c / spy[GAP].c, 9)   // the next bar is its own
        expect(vals(c.avg)[GAP + 1]).toBeCloseTo((carried + carried + spy[GAP].c) / 3, 9)
      }
    })

    it('none leaves the missing bar missing', async () => {
      const c = await run('none')
      expect(vals(c.ratio)[GAP]).toBe(null)
      expect(vals(c.ratio)[GAP + 1]).toBeCloseTo(BARS[GAP + 1].c / spy[GAP].c, 9)
    })
  })
})
