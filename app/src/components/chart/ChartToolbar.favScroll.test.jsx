// ⚡ (2026-12-01, the owner's session: many panes) THE FLOATING FAVOURITES BAR RE-MEASURES ONLY WHEN ITS CHART CAN HAVE MOVED.
// It listened to every scroll in the page (capture) and read its chart's rect at each one: a flip scrolls the list to its
// row, and every pane on the board, hidden double-buffer layers included, forced a layout for a scroll that moved none.
//   S1 (red first) a scroll of an element that does not hold the chart (the list) reads nothing
//   S2 a page scroll reads once per frame (three events, one read)
//   S3 a hidden layer reads nothing; its show re-measures
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { createRef } from 'react'
import ChartToolbar from './ChartToolbar'
import { mergeChartSettings } from './chartDefaults'
import { AuthContext } from '../../context/AuthContext'
import { LS_FAV } from './drawToolFavorites'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'

const props = {
  activeTool: 'cursor', setActiveTool: () => {}, color: '#c9a84c', setColor: () => {}, lineWidth: 1, setLineWidth: () => {},
  hasSelection: false, onDelete: () => {}, onClearAll: () => {}, onUndo: () => {}, onRedo: () => {}, drawingCount: 0,
  repeatMode: false, setRepeatMode: () => {}, chartSettings: mergeChartSettings({}), onUpdateSettings: () => {},
  magnet: false, setMagnet: () => {}, onReplayToggle: () => {}, setLineStyle: () => {}, setFontSize: () => {},
}
let frames = [], reads = 0, saved
beforeEach(() => {
  localStorage.setItem(LS_FAV, JSON.stringify(['trendline', 'horizontal']))
  frames = []; reads = 0
  saved = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame]
  globalThis.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length }
  globalThis.cancelAnimationFrame = () => {}
})
afterEach(() => { cleanup(); localStorage.removeItem(LS_FAV); [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = saved })
const runFrames = () => { const q = frames; frames = []; q.forEach((cb) => cb(0)) }

function setup(vis = null) {
  const bounds = createRef()
  const chart = document.createElement('div')
  chart.getBoundingClientRect = () => { reads++; return { left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400 } }
  const list = document.createElement('div')
  document.body.append(chart, list)
  bounds.current = chart
  const tree = (
    <AuthContext.Provider value={{ isPaid: true, user: null, loading: false }}>
      <ChartToolbar {...props} favBoundsRef={bounds} />
    </AuthContext.Provider>
  )
  render(vis ? <BoardVisibilityContext.Provider value={vis}>{tree}</BoardVisibilityContext.Provider> : tree)
  reads = 0
  return { chart, list }
}
const scroll = (target) => act(() => { target.dispatchEvent(new Event('scroll', { bubbles: false })) })

describe('the floating favourites bar and page scrolls', () => {
  it('S1 (red first) a scroll of an element that does not hold the chart reads nothing', () => {
    const { list } = setup()
    scroll(list); act(() => runFrames())
    expect(reads, 'a list scroll re-measured a chart it cannot move').toBe(0)
  })
  it('S2 a page scroll reads once per frame', () => {
    setup()
    scroll(document); scroll(document); scroll(document)
    expect(reads, 'NON-VACUITY: nothing read before the frame').toBe(0)
    act(() => runFrames())
    expect(reads).toBe(1)
  })
  it('S3 a hidden layer reads nothing; its show re-measures', () => {
    const vis = createBoardVisibility({ layer: true })
    setup(vis)
    act(() => { vis.set('hidden') })
    reads = 0
    scroll(document); act(() => runFrames())
    expect(reads, 'a hidden layer re-measured on a scroll').toBe(0)
    act(() => { vis.set('visible') }); act(() => runFrames())
    expect(reads, 'the show did not re-measure').toBe(1)
  })
})

// ⛔ (2026-12-01, owner: the favourites bar "duplicated over and over" on one chart) the bar portals to <body>, out of
// its hidden layer's `visibility: hidden`: every kept board and double-buffer shadow slot painted its own bar.
describe('the floating favourites bar follows its layer', () => {
  const bars = () => [...document.body.querySelectorAll('[title="Drag to move"]')].map((g) => g.parentElement)
  it('V1 (red first) a layer hidden at mount paints no bar; a shown one does', () => {
    const vis = createBoardVisibility({ layer: true })
    vis.set('hidden')
    setup(vis)
    setup(null)
    const all = bars()
    expect(all.length, 'NON-VACUITY: both toolbars mounted a bar').toBe(2)
    expect(all.filter((b) => b.style.visibility !== 'hidden').length, 'a hidden layer painted its bar').toBe(1)
  })
  it('V2 a hide and a show (and a quiet flip) move the bar in the change\'s own task', () => {
    const vis = createBoardVisibility({ layer: true })
    setup(vis)
    const [bar] = bars()
    expect(bar.style.visibility).toBe('')
    act(() => { vis.set('hidden') })
    expect(bar.style.visibility).toBe('hidden')
    act(() => { vis.flip('visible') })
    expect(bar.style.visibility, 'a quiet flip left the shown bar hidden').toBe('')
  })
})
