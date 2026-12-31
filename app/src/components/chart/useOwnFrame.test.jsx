// A screen's own chart asks for its hidden chart the moment it is given the ticker that one holds (useOwnFrame.js), and never otherwise. The real
// switch and its rules; the hidden chart is a stand-in that says what it holds. (The three screens themselves, in the press's own frame:
// pages/research/ResearchChart.realChart, pages/screener/shell/ReviewChart.realChart, pages/terminal/TerminalShell.realChart.)
// Mutation proof: the hook not called -> O1 red; `same` ignored -> O2 red; the switch ignored -> O3 red; no render of its own after the swap -> O5 red.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { cleanup, render, renderHook, screen } from '@testing-library/react'

const st = vi.hoisted(() => ({ held: [] }))
vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => false }))
vi.mock('../../data/barStore/prefetch', () => ({
  peekDisplayable: () => true, lakePending: () => false, deepPending: () => false, holdsBars: () => true, heldRows: () => 900,
  prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {},
  warmTypedSymbol: () => {}, warmTypedCandidates: () => {}, prepareTypedDaily: () => null, deviceWarm: () => Promise.resolve(false), tailAhead: () => {}, typedBeside: () => {}, tfsAhead: () => {},
}))
vi.mock('./engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => new Promise(() => {}), warmColumnsFor: () => {} }))

import useOwnFrame, { SOLO_OWN_FRAME_KEY, soloOwnFrameOn, __setSoloOwnFrameForTests } from './useOwnFrame'
import useSoloSwitch from './useSoloSwitch'
import { setFlipSwap } from './flipReady'
import { __setGridOwnFrameForTests } from './pressSwitch'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { frameOf } from '../../testing/ownTask'

const EXT = { current: false }
let asked, commits
const chart = () => {
  const h = renderHook(({ s, tf }) => { const own = useSoloSwitch(s, tf, EXT); useOwnFrame(own, s, tf); commits.push([s, own.sym]); return own }, { initialProps: { s: 'AAA', tf: 'D' } })
  setFlipSwap(h.result.current.member, { can: (s) => { asked.push(s); return st.held.includes(s) }, apply: (s) => { asked.push(`shown ${s}`); return true } })
  commits.length = 0
  return h
}
beforeEach(() => { asked = []; commits = []; st.held = ['BBB']; localStorage.clear(); __setSoloOwnFrameForTests(null); __setGridOwnFrameForTests(true); __resetChartSpeedForTests() })
afterEach(() => { cleanup(); __setSoloOwnFrameForTests(null); __setGridOwnFrameForTests(null); document.cookie = 'uct_chart_speed=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'; __resetChartSpeedForTests() })

describe("a screen's own chart, given a ticker", () => {
  it('O1 its hidden chart holds: shown once, in the commit that brings the ticker, and named in the render right after it', () => {
    const { rerender } = chart()
    rerender({ s: 'BBB', tf: 'D' })
    expect(asked).toEqual(['BBB', 'shown BBB'])
    expect(commits.slice(0, 2)).toEqual([['BBB', 'AAA'], ['BBB', 'BBB']])
    rerender({ s: 'BBB', tf: 'D' })
    expect(asked, 'the same ticker again asks nothing').toEqual(['BBB', 'shown BBB'])
  })
  it('O2 that comes with another timeframe, and a timeframe alone: not asked for', () => {
    const { rerender, result } = chart()
    rerender({ s: 'BBB', tf: 'W' })
    rerender({ s: 'BBB', tf: 'D' })
    expect([asked, result.current.sym]).toEqual([[], 'BBB'])
  })
  it('O3 with its switch off, or the server\'s kill, which wins over a browser that asked for it: an ordinary switch', () => {
    expect([SOLO_OWN_FRAME_KEY, soloOwnFrameOn()]).toEqual(['uct.solo.ownFrame', true])
    for (const off of [() => localStorage.setItem(SOLO_OWN_FRAME_KEY, '0'), () => { localStorage.setItem(SOLO_OWN_FRAME_KEY, '1'); document.cookie = 'uct_chart_speed=0; path=/'; __resetChartSpeedForTests() }]) {
      off(); __setSoloOwnFrameForTests(null)
      expect(soloOwnFrameOn()).toBe(false)
      const { rerender, result, unmount } = chart()
      rerender({ s: 'BBB', tf: 'D' })
      expect([asked, result.current.sym]).toEqual([[], 'BBB'])
      unmount()
    }
  })
  it('O4 it does not hold: an ordinary switch', () => {
    const { rerender, result } = chart()
    rerender({ s: 'CCC', tf: 'D' })
    expect([asked, result.current.sym]).toEqual([['CCC'], 'CCC'])
  })
  it("O5 by a click as the browser sends it: the picture and the chart's name are both in the click's own frame", async () => {
    let member = null
    const Chart = () => { const [s, pick] = useState('AAA'); const own = useSoloSwitch(s, 'D', EXT); useOwnFrame(own, s, 'D'); member = own.member; return <button onClick={() => pick('BBB')}>{own.sym}</button> }
    render(<Chart />)
    setFlipSwap(member, { can: (s) => st.held.includes(s), apply: (s) => { asked.push(`shown ${s}`); return true } })
    const button = screen.getByRole('button')
    expect(await frameOf(() => button.dispatchEvent(new MouseEvent('click', { bubbles: true })), () => [asked, button.textContent])).toEqual([['shown BBB'], 'BBB'])
  })
})
