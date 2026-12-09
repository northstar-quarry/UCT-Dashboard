// app/src/components/chart/__tests__/labelOverlapOptIn.test.jsx — visual step 16
//
// "Avoid label overlap", an OPT-IN per indicator, OFF by default (TradingView parity). Off: no
// tag moves, placement byte-identical to today's (`endLabelPlacement` alone). On: only that
// indicator's line-end tags are nudged vertically off the tags they overlap, inside their pane;
// left, value and anchor untouched. Undoable from the real settings panel.
import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { addInstance } from '../engine/instanceControls'
import { separateLabels, declutterMoves, avoidOverlapIdsOf } from '../engine/labelDeclutter'
import { endLabelPlacement } from '../engine/endLabel'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'

const HK = 'chart:declutter'
beforeEach(() => { _resetIndicatorHistoryForTests(); try { window.sessionStorage.clear() } catch { /* jsdom */ } })
afterEach(() => cleanup())

let latest = null
function Host({ initial }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}}
    onChange={(n) => { recordIndicatorChange(HK, cs, n); latest = n; setCs(n) }} />
}
const DEF_ID = 'rsLine'
const instOf = (cs) => (cs.indicatorInstances || []).find((i) => i && i.defId === DEF_ID)

// two overlapping tags in one pane (pane 1, 0..200): A (indicator a) at 50, B (indicator b) at 55, both 14 high
const placed = () => new Map([
  ['a::rs', { top: 50, height: 14, pane: 1, bandTop: 0, bandHeight: 200 }],
  ['b::rs', { top: 55, height: 14, pane: 1, bandTop: 0, bandHeight: 200 }],
  ['c::rs', { top: 55, height: 14, pane: 2, bandTop: 200, bandHeight: 100 }],
])

describe('Avoid label overlap: OFF is today exactly', () => {
  it('nothing opted in: no tag moves, and the placement is endLabelPlacement\'s alone', () => {
    expect(declutterMoves(placed(), new Set()).size).toBe(0)
    expect(declutterMoves(placed(), avoidOverlapIdsOf([{ instanceId: 'a' }, { instanceId: 'b', presentation: {} }])).size).toBe(0)
    const p = endLabelPlacement({ x: 100, y: 60, plotWidth: 400, paneHeight: 200, width: 40, height: 14 })
    expect(p).toEqual({ hidden: false, left: 56, top: 53 })
  })
})

describe('Avoid label overlap: ON nudges only the opted-in tags, vertically', () => {
  it('b opted in: b moves below a; a and the other pane stay', () => {
    const moves = declutterMoves(placed(), avoidOverlapIdsOf([{ instanceId: 'b', presentation: { avoidLabelOverlap: true } }]))
    expect([...moves]).toEqual([['b::rs', 66]])
  })
  it('a opted in (above b): a moves, b, the fixed one, stays', () => {
    const moves = declutterMoves(placed(), new Set(['a']))
    expect(moves.has('b::rs')).toBe(false)
    expect(moves.get('a::rs')).toBe(71)
  })
  it('at the pane\'s bottom it takes the slot above instead, never leaving the pane', () => {
    const m = separateLabels([
      { key: 'x', top: 180, height: 14, movable: false },
      { key: 'y', top: 182, height: 14, movable: true },
    ], { top: 0, bottom: 200 })
    expect(m.get('y')).toBe(164)
  })
  it('tags that do not overlap never move', () => {
    expect(separateLabels([
      { key: 'x', top: 10, height: 14, movable: true }, { key: 'y', top: 40, height: 14, movable: true },
    ], { top: 0, bottom: 200 }).size).toBe(0)
  })
})

describe('the panel switch', () => {
  it('RS Line: off by default; on stores the opt-in; Undo restores exactly', () => {
    latest = null
    const before = addInstance(mergeChartSettings(null), DEF_ID, registry)
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    const row = [...document.body.querySelectorAll('[data-structure-row]')].find((r) => /UCT Relative Strength/.test(r.textContent || ''))
    fireEvent.click(row)
    const sw = document.body.querySelector('[data-inspector-for] [data-field="__avoidLabelOverlap__"] [role="switch"]')
    expect(sw.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(sw)
    const on = instOf(mergeChartSettings(JSON.stringify(latest)))
    expect(on.presentation.avoidLabelOverlap).toBe(true)
    expect(avoidOverlapIdsOf([on]).has(on.instanceId)).toBe(true)
    // off again is the absent key, exactly as before it was ever on
    fireEvent.click(document.body.querySelector('[data-inspector-for] [data-field="__avoidLabelOverlap__"] [role="switch"]'))
    expect(JSON.stringify(instOf(latest))).toBe(JSON.stringify(instOf(before)))
    fireEvent.click(document.body.querySelector('[data-inspector-for] [data-field="__avoidLabelOverlap__"] [role="switch"]'))
    let cur = latest
    const want = JSON.stringify(instOf(mergeChartSettings(JSON.stringify(before))))
    for (let n = 0; n < 4 && JSON.stringify(instOf(cur)) !== want; n++) {
      expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
    }
    expect(JSON.stringify(instOf(cur))).toBe(JSON.stringify(instOf(mergeChartSettings(JSON.stringify(before)))))
  })
})
