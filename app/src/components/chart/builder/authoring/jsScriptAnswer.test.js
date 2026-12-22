import { describe, it, expect } from 'vitest'
import { settleJs, definitionFromScript, checkJs, MAX_JS_ROUNDS, MARKER_SIZE } from './jsScriptAnswer'
import { validateUserDefinitions } from '../../engine/nativeRegistry'

const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17]
const CHART = { bars: closes.map((c, i) => ({ t: Date.UTC(2026, 0, 5 + i), o: c, h: c + 1, l: c - 1, c, v: 1000 })), ctx: {} }
const GOOD = `indicator({ name: 'Fast over slow', pane: 'price',
  inputs: { fast: { type: 'int', default: 3, label: 'Fast' } },
  outputs: { f: { type: 'line', label: 'Fast', color: '#2962ff' }, x: { type: 'marker', label: 'Cross', position: 'below' } },
  compute(bar) { const f = bar.ta.sma('close', bar.input.fast); bar.set('f', f); return { f, x: bar.ta.crossover('close', 'f') } } })`
const answer = (source) => ({ ok: true, turn: 'js', reply: 'A fast average with cross markers.', script: { name: 'Fast', source, data: [], round: 0 } })

describe('the JavaScript answer in the builder', () => {
  it('⭐ a program that runs becomes a definition the registry validates and installs', async () => {
    const r = await settleJs(answer(GOOD), async () => null, { chart: CHART })
    expect(r.entry.jsScript.runs).toBe(true)
    const d = r.definition
    expect(d.compute).toMatchObject({ kind: 'script', source: GOOD })
    expect(d.placement).toEqual({ target: 'price' })
    expect(d.plots.map((p) => [p.key, p.style])).toEqual([['f', 'line'], ['x', 'markers']])
    // (2026-12-16) a signal that names no size is drawn to be seen: 1.5, not the chart's 8 px arrow
    expect(d.plots[1].marker).toEqual({ position: 'belowBar', shape: 'arrowUp', size: MARKER_SIZE })
    expect(MARKER_SIZE).toBe(1.5)
    expect(d.inputs).toEqual([{ key: 'fast', label: 'Fast', type: 'int', default: 3 }])
    const { defs, errors } = validateUserDefinitions([d])
    expect(errors).toEqual([])
    expect(defs).toHaveLength(1)
  })
  it('⭐ a failing program goes back with the sandbox\'s own error, and the repaired one is kept', async () => {
    const sent = []
    const r = await settleJs(answer('indicator({ outputs: { a: {} }, compute(bar) { return { a: nope } } })'),
      async (refusal) => { sent.push(refusal); return answer(GOOD) }, { chart: CHART })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ lane: 'js', round: 1 })
    expect(sent[0].errors[0]).toContain('nope')
    expect(r.entry.jsScript.runs).toBe(true)
  })
  it('⛔ repairs stop at the bound, and the entry names the error', async () => {
    let n = 0
    const bad = answer('indicator({ outputs: { a: {} }, compute(bar) { return { a: nope } } })')
    const r = await settleJs(bad, async () => { n += 1; return bad }, { chart: CHART })
    expect(n).toBe(MAX_JS_ROUNDS)
    expect(r.definition).toBe(null)
    expect(r.entry.lines[0]).toContain('could not run')
  })
  it('⛔ a proven Pine translation is never sent back for a repair: it runs or says why', async () => {
    let n = 0
    const bad = answer('indicator({ outputs: { a: {} }, compute(bar) { return { a: nope } } })')
    bad.script.proven = { outputs: {}, refused: [] }
    const r = await settleJs(bad, async () => { n += 1; return answer(GOOD) }, { chart: CHART })
    expect(n).toBe(0)
    expect(r.definition).toBe(null)
    expect(r.entry.lines[0]).toContain('could not run')
  })
  it('a program declaring no outputs does not run', async () => {
    expect((await checkJs('indicator({ outputs: {}, compute() { return {} } })', CHART)).ok).toBe(false)
  })
  it('an own-pane program is placed in a pane', () => {
    expect(definitionFromScript({ source: 'x' }, { pane: 'own', outputs: { a: { type: 'histogram' } } }).placement.target).toBe('pane')
  })
})

describe('a marker label from a value', () => {
  it('maps to marker.textFrom with the value output hidden, and validates', () => {
    const d = definitionFromScript({ source: 'x' }, { pane: 'price', outputs: {
      m: { type: 'marker', position: 'above', text: 'v' }, v: { type: 'value', label: 'Volume' } } })
    expect(d.plots[0].marker).toEqual({ position: 'aboveBar', shape: 'arrowDown', textFrom: 'v' })
    expect(d.plots[1]).toMatchObject({ key: 'v', hidden: true })
  })
})

describe('(2026-12-20, headline HL1220 breadth-D003) a count in a pane of its own', () => {
  const COUNT = (decl, expr) => `indicator({ name: 'Count', pane: 'own',
  outputs: { n: { type: 'line', label: 'N', color: '#a78bfa'${decl} } },
  compute(bar) { return { n: ${expr} } } })`
  const prec = async (src) => (await settleJs(answer(src), async () => null, { chart: CHART })).definition.plots[0].precision
  it('shows a whole-number output without decimals; a fraction, or the script\'s own decimals, keeps its own', async () => {
    expect(await prec(COUNT('', 'bar.index * 1000'))).toBe(0)
    expect(await prec(COUNT('', 'bar.close / 3'))).toBe(undefined)
    expect(await prec(COUNT(', decimals: 2', 'bar.index'))).toBe(2)
    expect(await prec(COUNT('', 'bar.index').replace("pane: 'own'", "pane: 'price'"))).toBe(undefined)
  })
})

describe('(2026-12-20, headline HL1220) a program\'s own pane scale', () => {
  const OSC = (scale) => `indicator({ name: 'Osc', pane: 'own', ${scale}
  outputs: { r: { type: 'line', label: 'R', color: '#a78bfa' } },
  compute(bar) { return { r: 50 + (bar.close - 13) } } })`
  it('frames its own pane to { min, max }, stored as the chart RSI\'s placement.scale', async () => {
    const r = await settleJs(answer(OSC('scale: { min: 0, max: 100 },')), async () => null, { chart: CHART })
    expect(r.entry.jsScript.runs).toBe(true)
    expect(r.definition.placement).toEqual({ target: 'pane', pane: { height: 0.2 }, scale: { min: 0, max: 100 } })
    expect(validateUserDefinitions([r.definition]).errors).toEqual([])
    const plain = await settleJs(answer(OSC('')), async () => null, { chart: CHART })
    expect(plain.definition.placement).toEqual({ target: 'pane', pane: { height: 0.2 } })
  })
  it('refuses a range that is not two numbers, max above min, and a scale on the price pane', async () => {
    expect((await checkJs(OSC('scale: { min: 100, max: 0 },'), CHART)).ok).toBe(false)
    const onPrice = (await checkJs(OSC('scale: { min: 0, max: 100 },').replace("pane: 'own'", "pane: 'price'"), CHART))
    expect(onPrice.ok).toBe(false)
    expect(String(onPrice.error && (onPrice.error.message || onPrice.error))).toMatch(/own pane/)
  })
})
