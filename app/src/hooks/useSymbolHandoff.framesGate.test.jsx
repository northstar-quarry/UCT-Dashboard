// ⭐ A1b (2026-12-01, `uct.deriveWorker`) — THE ONE-FRAME GROUP RULE, WITH THE DERIVE WORKER'S FRAMES IN IT.
// A linked group's member can show a row in the press's task only when the row's per-bar frames are ready
// (deriveFrames.framesReadyFor: always true with the switch off). One member's frames not ready: no decision, the group
// takes the round TOGETHER (never one chart alone); every member's ready: the first commit shows it on both.
// (The decision suite's harness, its frames check mocked per member timeframe.)
// ⭐⭐ ONE SYNCHRONOUS PASS FROM THE KEYDOWN (2026-11-21). The board's setGroupSym asks the linked group's charts,
// before it writes the symbol, whether EVERY one can show it in this task (handoffGroups.decideGroupShow). When
// they all can, the charts take the symbol in the render it arrives in: the FIRST commit after the request already
// shows it on both (today's path needs a second commit: the effect's setState). When any one cannot, nothing is
// decided and every chart takes today's path (its handoff, then the group round), unchanged.
// Commits are logged from a layout effect, so "one commit" and "never a mixed frame" are both read directly.
import { renderHook, act } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { ready: { '30': true, '60': true, '15': true }, columns: true, frames: { '30': true, '60': true } }
const resolvers = {}
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: (sym, tf) => sym === 'AAA' || !!st.ready[tf],
  lakePending: () => false,
  deepPending: () => false,
  holdsBars: () => true,
  heldRows: () => 0,
  prepareForDisplay: (sym, tf) => new Promise((r) => { resolvers[tf] = r }),
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/deriveFrames', () => ({ framesReadyFor: (sym, tf) => sym === 'AAA' || !!st.frames[tf], deriveFramesOn: () => false, deriveFramesStats: () => ({}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => st.columns,
  whenColumnsReady: () => new Promise(() => {}),
  warmColumnsFor: () => {},
}))

import useSymbolHandoff from './useSymbolHandoff'
import { neighborFramesStats, __resetNeighborFramesStatsForTests } from '../components/chart/neighborFrames'
import { decideGroupShow, decisionFor, __resetHandoffGroupsForTests, __resetScopeForTests } from './handoffGroups'

const G = 'charts:A'
let scope
beforeEach(() => {
  vi.useFakeTimers()
  st.ready = { '30': true, '60': true, '15': true }
  st.columns = true
  st.frames = { '30': true, '60': true }
  for (const k of Object.keys(resolvers)) delete resolvers[k]
  __resetHandoffGroupsForTests()
  scope = { board: 1 }
})
afterEach(() => { __resetScopeForTests(scope); vi.useRealTimers() })

// Two charts of one linked group in one tree (30m + 60m), the board's symbol and the first chart's timeframe as props.
function twoCharts({ settle = null, withScope = true } = {}) {
  const commits = []
  const h = renderHook(({ s, tf1 }) => {
    const a = useSymbolHandoff(s, tf1, { group: G, scope: withScope ? scope : null, settle })
    const b = useSymbolHandoff(s, '60', { group: G, scope: withScope ? scope : null, settle })
    useLayoutEffect(() => { commits.push(`${a}/${b}`) })
    return [a, b]
  }, { initialProps: { s: 'AAA', tf1: '30' } })
  commits.length = 0
  return { h, commits }
}
// the board's setGroupSym: decide, then write the symbol (one event)
function press(h, sym, props = {}) {
  let decided
  act(() => { decided = decideGroupShow(scope, G, sym); h.rerender({ s: sym, tf1: '30', ...props }) })
  return decided
}
const mixed = (commits) => commits.filter((p) => { const [a, b] = p.split('/'); return a !== b })

describe('the frames gate', () => {
  it("every member's frames are ready: decided, one commit shows it on both charts", () => {
    const { h, commits } = twoCharts()
    expect(press(h, 'BBB')).toBe(true)
    expect(commits).toEqual(['BBB/BBB'])
  })
  it("one member's frames are not ready: no decision; neither chart shows it alone", () => {
    st.frames['60'] = false
    const { h, commits } = twoCharts()
    expect(press(h, 'BBB')).toBe(false)
    expect(decisionFor(scope, G)).toBe(null)
    expect(commits[0]).toBe('AAA/AAA')
    expect(mixed(commits)).toEqual([])
  })
})

describe('the slow-switch log (what a long switch waited on, for the rig)', () => {
  it('a frames refusal is logged F:<sym>:<tf>; a switch shown 900 ms after its request is logged H with its route and outcome', async () => {
    __resetNeighborFramesStatsForTests()
    st.frames['60'] = false
    const first = twoCharts()
    expect(press(first.h, 'BBB')).toBe(false)
    expect(neighborFramesStats().slow).toContain('F:BBB:60')
    first.h.unmount()
    __resetHandoffGroupsForTests()
    st.frames['60'] = true
    st.ready['60'] = false
    const { h } = twoCharts()
    expect(press(h, 'BBB')).toBe(false)
    await act(async () => { vi.advanceTimersByTime(900); st.ready['60'] = true; resolvers['60']('current'); await Promise.resolve() })
    expect(h.result.current).toEqual(['BBB', 'BBB'])
    const H = neighborFramesStats().slow.filter((e) => e.startsWith('H:BBB:'))
    expect(H.length).toBeGreaterThan(0)
    expect(H.some((e) => /^H:BBB:60:prepare:[^:]+:[^:]+:(9\d\d|\d{4,})$/.test(e)), JSON.stringify(H)).toBe(true)
  })
  it('a fast switch logs nothing', () => {
    __resetNeighborFramesStatsForTests()
    const { h } = twoCharts()
    expect(press(h, 'BBB')).toBe(true)
    expect(neighborFramesStats().slow).toEqual([])
  })
})
