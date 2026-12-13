// The proven translation: a Pine script the engine refuses, its JavaScript translation, and the proof that decides,
// output by output, what is served. Every rule here is proven able to fail (a wrong translation is refused).
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import { inputsOf, outputsOf, taintOf } from './pineSourceFacts.js'
import { applySpans, engineServes, peelToCompile, prove, sameColumn, servedProgram, settingsCheck, variantOf,
  withInputDefault } from './pineTranslateProof.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })

const HARNESS = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
function setOf(file, name) {
  const cap = JSON.parse(fs.readFileSync(path.join(HARNESS, file), 'utf8'))
  const daily = cap.timeframe === '1D' || cap.timeframe === 'D'
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({
    t: daily ? new Date(t * 1000).toISOString().slice(0, 10) : t, o, h, l, c, v: v || 0 }))
  return { name, tf: daily ? 'D' : cap.timeframe, bars: bars.slice(-600), symbol: { ticker: cap.symbol.name, exchange: cap.symbol.exchange } }
}

// a script the engine refuses (its timeframe is computed while running), with outputs that never read the refusal
const PINE = `//@version=5
indicator("Smoke RSI", overlay=false)
len = input.int(14, "Length", minval=1, maxval=200)
show = input.bool(true, "Show MA")
r = ta.rsi(close, len)
m = ta.sma(r, 9)
tf = timeframe.isdaily ? "W" : str.tostring(timeframe.multiplier * 4)
hx = request.security(syminfo.tickerid, tf, close)
plot(r, "RSI", color=color.purple)
plot(show ? m : na, "MA", color=color.orange)
plot(hx, "HTF close")
hline(70, "Upper")
plotshape(ta.crossover(r, 70), "Cross", shape.triangleup, location.top)
`
const JS = (body) => `indicator({
  name: 'Smoke RSI', pane: 'own',
  inputs: { len: { type: 'int', default: 14, min: 1, max: 200, label: 'Length' }, show: { type: 'bool', default: true, label: 'Show MA' } },
  data: [],
  outputs: {
    rsi: { type: 'line', label: 'RSI', color: '#9C27B0' },
    ma: { type: 'line', label: 'MA', color: '#FF9800' },
    htf: { type: 'line', label: 'HTF close' },
    upper: { type: 'hline', price: 70, label: 'Upper' },
    cross: { type: 'marker', label: 'Cross', position: 'above' },
  },
  compute(bar) {
    const r = bar.set('r', bar.ta.rsi('close', bar.input.len))
    ${body}
    return { rsi: r, ma: bar.input.show ? m : null, htf: bar.close, cross: bar.ta.crossover('r', 70) }
  },
})`
const MAP = [{ key: 'rsi', pine_line: 9 }, { key: 'ma', pine_line: 10 }, { key: 'htf', pine_line: 11 },
  { key: 'upper', pine_line: 12 }, { key: 'cross', pine_line: 13 }]

describe('the Pine source facts', () => {
  it('reads inputs with their names, titles, defaults and ranges', () => {
    const { inputs } = inputsOf(PINE)
    expect(inputs.map((i) => [i.name, i.kind, i.title, i.default, i.min, i.max])).toEqual([
      ['len', 'int', 'Length', 14, 1, 200], ['show', 'bool', 'Show MA', true, null, null]])
  })
  it('reads a level at a setting by the setting\'s name', () => {
    const { outputs } = outputsOf('//@version=5\nindicator("t")\nob = input.int(70, "OB")\nhline(ob, "Upper")\n')
    expect(outputs[0]).toMatchObject({ kind: 'hline', hlinePrice: null, hlineName: 'ob' })
  })
  it('reads outputs by line, kind and title', () => {
    const { outputs } = outputsOf(PINE)
    expect(outputs.map((o) => [o.line, o.kind, o.title])).toEqual([
      [9, 'plot', 'RSI'], [10, 'plot', 'MA'], [11, 'plot', 'HTF close'], [12, 'hline', 'Upper'], [13, 'plotshape', 'Cross']])
  })
  it('taints what a peeled statement assigns and everything it flows into, and nothing else', () => {
    const src = `//@version=5
indicator("t")
a = close
b = request.security(syminfo.tickerid, tf, close)
c = b * 2
var float d = na
if c > a
    d := close
e = ta.sma(a, 3)
plot(d)
plot(e)
`
    const { tainted } = taintOf(src, [{ start: 4, end: 4 }])
    expect([...tainted].sort()).toEqual(['b', 'c', 'd'])
  })
  it('taints every name a blanked block assigns, and a function a peel touched', () => {
    const src = `//@version=5
indicator("t")
var float x = 0.0
f(v) =>
    v * request.security(syminfo.tickerid, "W", close)
if close > open
    x := close
y = f(close)
z = ta.ema(close, 5)
`
    const { tainted } = taintOf(src, [{ start: 6, end: 7 }, { start: 5, end: 5 }])
    expect(tainted.has('x')).toBe(true)
    expect(tainted.has('f')).toBe(true)
    expect(tainted.has('y')).toBe(true)
    expect(tainted.has('z')).toBe(false)
  })
})

describe('settings', () => {
  const pine = inputsOf(PINE).inputs
  it('holds every Pine input to a setting with the same name, label, default and range', () => {
    expect(settingsCheck(pine, { len: { type: 'int', default: 14, min: 1, max: 200, label: 'Length' },
      show: { type: 'bool', default: true, label: 'Show MA' } }).ok).toBe(true)
    const bad = settingsCheck(pine, { len: { type: 'int', default: 20, min: 1, max: 200, label: 'Length' },
      show: { type: 'bool', default: true, label: 'Show MA' } })
    expect(bad.ok).toBe(false)
    expect(bad.problems[0]).toMatch(/default 20 is not Pine's 14/)
    expect(settingsCheck(pine, { len: { type: 'int', default: 14, min: 2, max: 200, label: 'Length' },
      show: { type: 'bool', default: true, label: 'Show MA' } }).ok).toBe(false)
    expect(settingsCheck(pine, { len: { type: 'int', default: 14, min: 1, max: 200, label: 'Length' } }).ok).toBe(false)
  })
  it('changes one setting inside its range, in the source and for the program', () => {
    expect(variantOf(pine[0])).toBe(15)
    expect(variantOf(pine[1])).toBe(false)
    expect(variantOf({ kind: 'int', default: 200, max: 200, min: 1 })).toBe(199)
    expect(withInputDefault(PINE, pine[0], 15)).toContain('len = input.int(15, "Length"')
  })
})

describe('the comparison', () => {
  it('is strict about na and holds the harness tolerance', () => {
    expect(sameColumn([1, null, 3], [1, null, 3]).same).toBe(true)
    expect(sameColumn([1, null, 3], [1, 2, 3]).same).toBe(false)
    expect(sameColumn([100], [100 + 1e-12]).same).toBe(true)
    expect(sameColumn([100], [100.001]).same).toBe(false)
    expect(sameColumn([0, 1], [0, 1], { marker: true }).same).toBe(true)
    expect(sameColumn([0, 1], [1, 1], { marker: true }).same).toBe(false)
  })
})

describe('the served program', () => {
  it('draws no refused output and no drawing, and leaves the proven columns as they were', () => {
    const src = JS(`const m = bar.ta.sma('r', 9); if (bar.isLast) bar.label('x', bar.index, bar.close, 'hi')`)
    const bars = setOf('k-clustering-rddt-1d-2026-09-28.json', 'RDDT 1D').bars
    const raw = runScript(Q, src, { bars })
    const served = runScript(Q, servedProgram(src, { refused: ['htf'] }), { bars })
    expect(Object.keys(served.meta.outputs)).not.toContain('htf')
    expect(served.columns.htf).toBeUndefined()
    expect(served.drawings).toEqual([])
    expect(raw.drawings.length).toBe(1)
    expect(Array.from(served.columns.rsi)).toEqual(Array.from(raw.columns.rsi))
  })
})

describe('the proof', () => {
  const sets = [setOf('k-clustering-rddt-1d-2026-09-28.json', 'RDDT 1D')]
  it('runs only on a script the engine refuses', () => {
    expect(engineServes(PINE).serves).toBe(false)
    expect(engineServes('//@version=5\nindicator("ok")\nplot(ta.sma(close, 5))\n').serves).toBe(true)
  })
  it('peels the refused statement, and the peeled program compiles', () => {
    const peel = peelToCompile(PINE)
    expect(peel.ok).toBe(true)
    expect(peel.spans.map((s) => s.start)).toContain(8)
    expect(engineServes(applySpans(PINE, peel.spans)).serves).toBe(true)
  })
  it('serves what equals the engine, refuses what reads the refusal, names the proof', () => {
    const rec = prove(Q, { pine: PINE, js: JS(`const m = bar.ta.sma('r', 9)`), map: MAP, sets, captures: [] })
    expect(rec.served).toBe(true)
    expect(rec.outputs.rsi.proof).toBe('engine')
    expect(rec.outputs.ma.proof).toBe('engine')
    expect(rec.outputs.cross.proof).toBe('engine')
    expect(rec.outputs.upper.proof).toBe('static')
    expect(rec.refused.find((r) => r.key === 'htf').why).toMatch(/refused/)
    expect(rec.servedSource).toContain(JS(`const m = bar.ta.sma('r', 9)`))
  }, 120000)
  it('refuses a translation that differs on any bar', () => {
    const rec = prove(Q, { pine: PINE, js: JS(`const m = bar.ta.sma('r', 10)`), map: MAP, sets, captures: [] })
    const ma = rec.refused.find((r) => r.key === 'ma')
    expect(ma.mismatch).toBe(true)
    expect(rec.outputs.ma).toBeUndefined()
  }, 120000)
  it('refuses a translation that is right at the defaults and wrong at another setting', () => {
    // `show` ignored: equal while show is on, different once it is off
    const js = JS(`const m = bar.ta.sma('r', 9)`).replace('ma: bar.input.show ? m : null', 'ma: m')
    const rec = prove(Q, { pine: PINE, js, map: MAP, sets, captures: [] })
    expect(rec.outputs.ma).toBeUndefined()
    expect(rec.refused.find((r) => r.key === 'ma').why).toMatch(/show = false/)
  }, 120000)
  it('refuses the whole translation when a setting is not the Pine input', () => {
    const js = JS(`const m = bar.ta.sma('r', 9)`).replace("default: 14", 'default: 20')
    const rec = prove(Q, { pine: PINE, js, map: MAP, sets, captures: [] })
    expect(rec.served).toBe(false)
    expect(rec.why).toBe('settings')
  }, 120000)
  it('proves against TradingView where a capture is given, and refuses on its first difference', () => {
    const bars = sets[0].bars
    const truth = runScript(Q, JS(`const m = bar.ta.sma('r', 9)`), { bars })
    const cap = { id: 'synthetic', bars, plots: [{ title: 'HTF close', values: Array.from(truth.columns.htf) }] }
    const ok = prove(Q, { pine: PINE, js: JS(`const m = bar.ta.sma('r', 9)`), map: MAP, sets, captures: [cap] })
    expect(ok.outputs.htf.proof).toBe('tradingview')
    const wrong = { ...cap, plots: [{ title: 'HTF close', values: Array.from(truth.columns.htf, (v, i) => (i === 300 ? v + 1 : v)) }] }
    const no = prove(Q, { pine: PINE, js: JS(`const m = bar.ta.sma('r', 9)`), map: MAP, sets, captures: [wrong] })
    expect(no.outputs.htf).toBeUndefined()
    expect(no.refused.find((r) => r.key === 'htf').why).toMatch(/TradingView/)
  }, 120000)
  it('proves a background bar by bar against the engine\'s own paint, and refuses one off by a shade', () => {
    const pine = PINE.replace('plotshape(', 'bgcolor(r > 60 ? color.new(color.red, 80) : na, title="Hot")\nplotshape(')
    const js = (alpha) => JS(`const m = bar.ta.sma('r', 9)`)
      .replace("cross: { type: 'marker'", "hot: { type: 'background', label: 'Hot', color: '#FF525233' },\n    cross: { type: 'marker'")
      .replace('return { rsi: r,', `return { hot: r !== null && r > 60 ? '#FF5252${alpha}' : null, rsi: r,`)
    const map = [...MAP.slice(0, 4), { key: 'hot', pine_line: 13 }, { key: 'cross', pine_line: 14 }]
    const ok = prove(Q, { pine, js: js('33'), map, sets, captures: [] })
    expect(ok.outputs.hot && ok.outputs.hot.proof).toBe('engine')
    const off = prove(Q, { pine, js: js('40'), map, sets, captures: [] })
    expect(off.outputs.hot).toBeUndefined()
    expect(off.refused.find((r) => r.key === 'hot').mismatch).toBe(true)
  }, 120000)
  it('proves drawings as one set against the engine\'s own drawings, and draws none when they differ', () => {
    const pine = PINE.replace('plotshape(', 'if barstate.islast\n    label.new(bar_index - 2, high, "Top", color=color.red)\nplotshape(')
    const js = (x) => JS(`const m = bar.ta.sma('r', 9); if (bar.isLast) bar.label('top', bar.index - ${x}, bar.past('high', ${x}) === null ? null : bar.high, 'Top', { color: '#FF5252' })`)
    const map = [...MAP.slice(0, 4), { key: 'cross', pine_line: 15 }]
    const ok = prove(Q, { pine, js: js(2), map, sets, captures: [] })
    expect(ok.drawingsProof && ok.drawingsProof.proof).toBe('engine')
    expect(ok.drawings).toBe(null)
    const off = prove(Q, { pine, js: js(3), map, sets, captures: [] })
    expect(off.drawingsProof).toBe(null)
    expect(off.drawings).toMatch(/differ/)
    expect(off.servedSource).not.toBe(null)
  }, 120000)
  it('serves a one-colour fill between two served edges in the Pine fill\'s colour, and refuses another shade', () => {
    const pine = PINE.replace('plot(r, "RSI", color=color.purple)', 'p1 = plot(r, "RSI", color=color.purple)')
      .replace('plot(show ? m : na, "MA", color=color.orange)', 'p2 = plot(show ? m : na, "MA", color=color.orange)')
      .replace('plotshape(', 'fill(p1, p2, color=color.new(color.green, 80), title="Band")\nplotshape(')
    const js = (c) => JS(`const m = bar.ta.sma('r', 9)`)
      .replace("cross: { type: 'marker'", `band: { type: 'fill', label: 'Band', between: ['rsi', 'ma'], color: '${c}' },\n    cross: { type: 'marker'`)
    const map = [...MAP.slice(0, 4), { key: 'band', pine_line: 13 }, { key: 'cross', pine_line: 14 }]
    const ok = prove(Q, { pine, js: js('#4CAF5033'), map, sets, captures: [] })
    expect(ok.outputs.band && ok.outputs.band.proof).toBe('static')
    const off = prove(Q, { pine, js: js('#4CAF5066'), map, sets, captures: [] })
    expect(off.outputs.band).toBeUndefined()
  }, 120000)
})
