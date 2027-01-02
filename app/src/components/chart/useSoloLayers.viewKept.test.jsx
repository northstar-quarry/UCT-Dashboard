// (2027-01-02, `uct.press.handScale`) THE CHART'S WORD THAT THE VIEW IT KEEPS HAS CHANGED (a dragged price scale: StockChart persistViewLock) REACHES THE
// DOUBLE BUFFER ON A SCREEN WITH A CHART OF ITS OWN TOO (a research page, the Terminal's price panel, Review charts, a grid cell). useSoloLayers wraps
// each layer's reporter: a wrapper that forgot the word would leave the first press after a drag the full redraw there, and nothing would say so.
import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const db = vi.hoisted(() => ({ kept: [], reports: [] }))
vi.mock('./useDoubleBuffer', () => ({
  doubleBufferEligible: () => true,
  useDoubleBuffer: () => ({
    on: true, front: 0, syms: ['AAA', 'BBB'], handles: [null, null], focusFront: () => {}, viewChanged: () => {},
    reporters: [0, 1].map((i) => Object.assign((r) => { db.reports.push([i, r.sym]) }, { viewKept: () => { db.kept.push(i) } })),
  }),
}))
vi.mock('../../hooks/usePreferences', () => ({ default: () => ({ prefs: {} }) }))

const { useSoloLayers } = await import('./useSoloLayers')

describe('a screen with a chart of its own', () => {
  it("passes each layer's word on to the double buffer, and its reports as before", () => {
    const h = renderHook(() => useSoloLayers({ sym: 'AAA', member: {}, scope: {} }))
    h.result.current.reporters[0].viewKept()
    h.result.current.reporters[1].viewKept()
    expect(db.kept).toEqual([0, 1])
    h.result.current.reporters[1]({ sym: 'BBB' })
    expect(db.reports).toEqual([[1, 'BBB']])
  })
})
