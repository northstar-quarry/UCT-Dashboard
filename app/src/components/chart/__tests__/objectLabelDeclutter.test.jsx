// app/src/components/chart/__tests__/objectLabelDeclutter.test.jsx — visual step 21
//
// "Avoid label overlap" (opt-in, OFF by default = TradingView parity) reaches a script's label objects: overlapping
// labels are nudged vertically only; labels that do not cross on both axes never move; off = the same state and
// signature handed to the layer, and the panel switch (offered for a script that draws labels) undoes exactly.
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { setIndicatorEnabled } from '../engine/instanceControls'
import { separateLabelBoxes } from '../engine/labelDeclutter'
import { labelNudges, paintObjects } from '../engine/objectCanvas'
import { styledObjectLayer } from '../engine/binder'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, setRuntimeKillList } from '../engine/runtimeKill'

describe('separateLabelBoxes', () => {
  it('two labels crossing on both axes: the lower one moves down, vertically only', () => {
    const m = separateLabelBoxes([{ x0: 0, x1: 40, top: 50, height: 20 }, { x0: 10, x1: 50, top: 55, height: 20 }], { top: 0, bottom: 300 })
    expect([...m]).toEqual([[1, 17]])
  })
  it('side by side (no horizontal crossing): nothing moves', () => {
    expect(separateLabelBoxes([{ x0: 0, x1: 40, top: 50, height: 20 }, { x0: 60, x1: 90, top: 55, height: 20 }]).size).toBe(0)
  })
  it('at the pane bottom it takes the slot above instead, inside the pane', () => {
    const m = separateLabelBoxes([{ x0: 0, x1: 40, top: 275, height: 20 }, { x0: 0, x1: 40, top: 278, height: 20 }], { top: 0, bottom: 300 })
    expect(m.get(1)).toBe(253 - 278)
  })
})

describe('the canvas pass', () => {
  const ctx = { save() {}, restore() {}, measureText: (t) => ({ width: t.length * 7 }), font: '' }
  const xy = (x, y) => ({ x, y })
  it('two labels on one point are parted; a lone label is not', () => {
    const labels = [{ x: 100, y: 100, text: 'A', style: 'label_center' }, { x: 100, y: 100, text: 'B', style: 'label_center' },
      { x: 400, y: 20, text: 'C', style: 'label_center' }]
    const n = labelNudges(ctx, labels, xy, 300)
    expect(n.has(0)).toBe(false)
    expect(n.get(1)).toBeGreaterThan(0)
    expect(n.has(2)).toBe(false)
  })
})

describe('the painter', () => {
  const rec = () => {
    const calls = []
    const r = (n) => (...a) => calls.push([n, ...a])
    return { calls, save: r('save'), restore: r('restore'), beginPath: r('b'), closePath: r('c'), moveTo: r('m'), lineTo: r('l'),
      stroke: r('s'), fill: r('f'), fillRect: r('fillRect'), strokeRect: r('sr'), fillText: r('fillText'), setLineDash: r('d'),
      measureText: (t) => ({ width: t.length * 6 }) }
  }
  const m = { timeToX: (t) => t, priceToY: (p) => 500 - p, width: 1000, height: 500 }
  const labels = [{ id: 1, x: 100, y: 200, text: 'A', style: 'label_center', color: '#2962ff' },
    { id: 2, x: 100, y: 200, text: 'B', style: 'label_center', color: '#2962ff' }]
  const rects = (ctx) => ctx.calls.filter((c) => c[0] === 'fillRect').map((c) => c[2])
  it('off (no opt-in): the two bodies stack where their values put them', () => {
    const ctx = rec()
    paintObjects(ctx, { labels }, m)
    const [a, b] = rects(ctx)
    expect(a).toBe(b)
  })
  it('on: the second body is drawn lower; x unchanged', () => {
    const ctx = rec()
    paintObjects(ctx, { labels, avoidLabelOverlap: true }, m)
    const r = ctx.calls.filter((c) => c[0] === 'fillRect')
    expect(r[1][2]).toBeGreaterThan(r[0][2])
    expect(r[1][1]).toBe(r[0][1])
  })
})

describe('the layer is handed the opt-in, off is today', () => {
  const STATE = Object.freeze({ labels: [{ id: 1 }], lines: [], boxes: [] })
  it('off: the very same state and signature', () => {
    const [s, sig] = styledObjectLayer(STATE, 'base', { instanceId: 'i' })
    expect(s).toBe(STATE)
    expect(sig).toBe('base')
  })
  it('on: the state carries the opt-in and the signature moves', () => {
    const [s, sig] = styledObjectLayer(STATE, 'base', { instanceId: 'i', presentation: { avoidLabelOverlap: true } })
    expect(s.avoidLabelOverlap).toBe(true)
    expect(s.labels).toBe(STATE.labels)
    expect(sig).not.toBe('base')
  })
})

const ID = 'u_objdecl01'
const SRC = '//@version=5\nindicator("Tags", overlay = true)\nvar label b = label.new(bar_index, high, "Hi")\nplot(close, "Close")\n'
const HK = 'chart:objdecl'
describe('the panel switch for a script that draws labels', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
    vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
    setRuntimeKillList([])
    _resetIndicatorHistoryForTests()
    const minted = memberPaneDefinition({ source: SRC, id: ID, name: 'Tags' })
    expect(minted.ok, minted.reason).toBe(true)
    expect(registry.installUserDefinitions([minted.definition]).installed.length).toBe(1)
  })
  afterEach(() => { cleanup(); registry.uninstallUserDefinition(ID); __resetRuntimePanePermission(); vi.unstubAllEnvs() })

  it('off by default; on stores the opt-in; Undo restores exactly', () => {
    let latest = null
    function Host({ initial }) {
      const [cs, setCs] = useState(initial)
      return <ChartSettingsModal open settings={cs} onClose={() => {}}
        onChange={(n) => { recordIndicatorChange(HK, cs, n); latest = n; setCs(n) }} />
    }
    const instOf = (cs) => (cs.indicatorInstances || []).find((i) => i && i.defId === ID)
    const before = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Tags/.test(r.textContent || '')))
    const sw = document.body.querySelector('[data-inspector-for] [data-field="__avoidLabelOverlap__"] [role="switch"]')
    expect(sw.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(sw)
    expect(instOf(mergeChartSettings(JSON.stringify(latest))).presentation.avoidLabelOverlap).toBe(true)
    let cur = latest
    const want = JSON.stringify(instOf(mergeChartSettings(JSON.stringify(before))))
    for (let n = 0; n < 3 && JSON.stringify(instOf(cur)) !== want; n++) {
      expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
    }
    expect(JSON.stringify(instOf(cur))).toBe(want)
  })
})
