// app/src/components/chart/__tests__/neonGlowLook.test.jsx — visual step 15
//
// The "Neon" Look glows: a capped shadow stroke drawn UNDER the line by a series primitive
// (`engine/glowPrimitive.js`), from the same column. Every other Look clears it; it never
// changes a value or a series option; undoable; and one frame's glow holds to its budget.
import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { addInstance } from '../engine/instanceControls'
import { presentedPlot } from '../engine/presentation'
import { seriesOptionsForPlot } from '../engine/pool'
import { STYLE_PRESET_NAMES } from '../builder/authoring/stylePresets'
import { applyInstanceStylePreset } from '../instanceStylePreset'
import { glowPoints, paintGlow, GLOW_MAX_POINTS, GLOW_BLUR } from '../engine/glowPrimitive'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'

const HK = 'chart:glow'
beforeEach(() => { _resetIndicatorHistoryForTests(); try { window.sessionStorage.clear() } catch { /* jsdom */ } })
afterEach(() => cleanup())

let latest = null
function Host({ initial }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}}
    onChange={(n) => { recordIndicatorChange(HK, cs, n); latest = n; setCs(n) }} />
}
const rsiOf = (cs) => (cs.indicatorInstances || []).find((i) => i && i.defId === 'rsi')
const plot = () => registry.getDefinition('rsi').plots.find((p) => p.key === 'rsi')

describe('the neon Look glows', () => {
  it('Neon on RSI glows; Minimal clears it; series options and values unchanged; Undo restores', () => {
    latest = null
    const before = addInstance(mergeChartSettings(null), 'rsi', registry)
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Relative Strength/.test(r.textContent || '')))
    const pick = () => document.body.querySelector('[data-inspector-for] [data-field="__lookPreset__"] select')
    fireEvent.change(pick(), { target: { value: 'neon' } })
    const neon = rsiOf(mergeChartSettings(JSON.stringify(latest)))
    expect(neon.presentation.plots.rsi.glow).toBe(true)
    const drawn = presentedPlot(plot(), neon)
    expect(drawn.glow).toBe(true)
    // the glow is never a series option: the line's own options are those of the same look without it
    const { glow: _g, ...noGlow } = drawn
    expect(seriesOptionsForPlot(drawn, {})).toEqual(seriesOptionsForPlot(noGlow, {}))
    fireEvent.change(pick(), { target: { value: 'minimal' } })
    const minimal = rsiOf(mergeChartSettings(JSON.stringify(latest)))
    expect((minimal.presentation.plots.rsi || {}).glow).toBeUndefined()
    expect(presentedPlot(plot(), minimal).glow).toBeUndefined()
    let cur = latest
    const want = JSON.stringify(rsiOf(mergeChartSettings(JSON.stringify(before))))
    for (let n = 0; n < 3 && JSON.stringify(rsiOf(cur)) !== want; n++) {
      expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
    }
    expect(JSON.stringify(rsiOf(cur))).toBe(want)
  })

  it('only the neon Look glows', () => {
    const def = { id: 'x', plots: [{ key: 'a', style: 'line', color: '#123456', width: 1 }] }
    const reg = { getDefinition: () => def }
    const cs = { indicatorInstances: [{ instanceId: 'i1', defId: 'x', inputs: {} }] }
    for (const name of STYLE_PRESET_NAMES) {
      const inst = applyInstanceStylePreset(cs, 'i1', name, reg).indicatorInstances[0]
      expect(presentedPlot(def.plots[0], inst).glow === true, name).toBe(name === 'neon')
    }
  })

  it('the glow reads the column it is handed and writes nothing back', () => {
    const values = Float64Array.from({ length: 50 }, (_, i) => i)
    const copy = Float64Array.from(values)
    const pts = glowPoints(values, values, { timeToX: (t) => t * 10, priceToY: (p) => 100 - p, width: 400 })
    expect(Array.from(values)).toEqual(Array.from(copy))
    expect(pts.filter(Boolean).every((p) => p.y === 100 - p.x / 10)).toBe(true)
  })

  it('PERFORMANCE BUDGET: 200,000 bars, all on screen, is capped and painted within 30 ms', () => {
    const n = 200000
    const values = new Float64Array(n); const times = new Float64Array(n)
    for (let i = 0; i < n; i++) { values[i] = Math.sin(i / 50) * 10 + 50; times[i] = i }
    const m = { timeToX: (t) => t * (1200 / n), priceToY: (p) => 300 - p * 3, width: 1200 }
    let ops = 0
    const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => { ops++ }), set: (t, k, v) => { t[k] = v; return true } })
    glowPoints(values, times, m) // warm
    const runs = []
    let pts = null
    for (let r = 0; r < 5; r++) {
      const t0 = performance.now()
      pts = glowPoints(values, times, m)
      paintGlow(ctx, pts, { color: '#00f5ff', width: 2 })
      runs.push(performance.now() - t0)
    }
    runs.sort((a, b) => a - b)
    expect(GLOW_MAX_POINTS).toBe(1500)
    expect(pts.length).toBeLessThanOrEqual(1500)
    expect(ctx.shadowBlur).toBe(GLOW_BLUR)
    expect(ops / 5).toBeLessThanOrEqual(1500 + 10)
    expect(runs[2]).toBeLessThan(30)
  })

  it('PERFORMANCE BUDGET: off screen bars are not walked (a 200,000-bar column, 300 on screen)', () => {
    const n = 200000
    const values = new Float64Array(n).fill(1); const times = new Float64Array(n)
    for (let i = 0; i < n; i++) times[i] = i
    let calls = 0
    const m = { timeToX: (t) => { calls++; return (t - (n - 300)) * 4 }, priceToY: () => 10, width: 1200 }
    const pts = glowPoints(values, times, m)
    expect(pts.filter(Boolean).length).toBeGreaterThanOrEqual(300)
    expect(pts.length).toBeLessThanOrEqual(304)
    expect(calls).toBeLessThan(400 + 2 * 40)
  })
})
