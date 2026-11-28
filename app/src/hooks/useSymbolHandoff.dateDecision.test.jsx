// ⛔ (review of #3081: mutant DN3 survived) THE LINKED GROUP'S INSTANT DECISION AT A MEMBER DATE. The board's key handler asks
// every member whether it can show the symbol in this task (handoffGroups.decideGroupShow -> canShowNow ->
// decisionGateFor). At a member date a D member's need is every row back through the date (paintLog.viewNeed with its
// timeframe), so a cover page that does not reach the date can NOT show now; it takes the hold. Without the timeframe the
// gate asked the view's span only and showed the cover page framed at its earliest bars.
//   G1 a D member at 1/3/2006 on a cover page (1,100 rows answered, the deep history due): the group decides NO
//   G2 CONTROL: the same member without a date: the cover page meets the view's need, the group decides YES
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true,
  lakePending: () => false,
  deepPending: () => true,
  holdsBars: () => true,
  devicePaints: () => false,
  heldRows: () => 1100,
  prepareForDisplay: () => new Promise(() => {}),
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true,
  whenColumnsReady: () => new Promise(() => {}),
  warmColumnsFor: () => {},
}))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => false }))

import useSymbolHandoff from './useSymbolHandoff'
import { decideGroupShow, __resetHandoffGroupsForTests, __resetScopeForTests } from './handoffGroups'
import { noteMemberView } from '../components/chart/paintLog'
import { noteMemberDate } from '../components/chart/viewDate'

const G = 'charts:A'
let scope
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.parse('2026-11-27T21:00:00Z')); __resetHandoffGroupsForTests(); scope = { board: 1 } })
afterEach(() => { __resetScopeForTests(scope); vi.useRealTimers() })

function dMember(dated) {
  const m = {}
  noteMemberView(m, 131)
  if (dated) noteMemberDate(m, { rightMs: Date.parse('2006-01-03T12:00:00Z'), offset: 0.5, width: 131, tf: 'D' })
  const h = renderHook(({ s }) => useSymbolHandoff(s, 'D', { group: G, scope, member: m }), { initialProps: { s: 'AAA' } })
  return h
}
const decide = (sym) => { let d; act(() => { d = decideGroupShow(scope, G, sym) }); return d }

describe('a linked group decides at a member date', () => {
  it('G1 a D member at 1/3/2006 holding a cover page with the deep history due: the group cannot show it now', () => {
    dMember(true)
    expect(decide('BBB')).toBe(false)
  })
  it('G2 CONTROL: the same member without a date: the cover page meets the need, the group shows it now', () => {
    dMember(false)
    expect(decide('BBB')).toBe(true)
  })
})
