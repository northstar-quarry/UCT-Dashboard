// The switch report's `ethp`, through the real handoff (2026-12-29): the page names what a chart was drawn from
// (extCopyOf, handed to lib/switchSpeed at module load), and only for a chart an extended-hours copy could answer. Which
// session a chart shows is the CHART's own word (`showExtended`: a boolean, or a ref read now), else the page's.
//
// Real: useSymbolHandoff, handoffGroups, the paint record, lib/switchSpeed. Stubbed: the device store's switch (on: one
// answer per page load, read when the module loads) and the bar store, whose answer to extCopyIn a test sets by symbol.
import { render, fireEvent, act } from '@testing-library/react'
import { useLayoutEffect, useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => true }))
const st = vi.hoisted(() => ({ asked: [], from: {} }))
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true, lakePending: () => false, deepPending: () => false, holdsBars: () => true, heldRows: () => 0,
  devicePaints: () => true, deviceHold: () => null, deviceWarm: () => undefined, watch: () => null, askForDisplay: () => {},
  prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {},
  extCopyIn: (sym, tf) => { st.asked.push(`${sym}:${tf}`); return tf === 'D' ? null : (st.from[`${sym}:${tf}`] ?? 'none') },
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))

import useSymbolHandoff, { extCopyOf } from './useSymbolHandoff'
import { beginGroupSwitch, __resetHandoffGroupsForTests, __resetScopeForTests } from './handoffGroups'
import { recordPaint } from '../components/chart/paintLog'
import { noteMemberDate } from '../components/chart/viewDate'
import { setViewShowExtended, holdOvernightView } from '../utils/viewSession'
import { SWITCH_ETHP, chartPress, takeSwitchCounts, __resetSwitchSpeedForTests, __setSwitchClockForTests } from '../lib/switchSpeed'

const G = 'charts:A'
let scope
let frames
let clock
let pressAt

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-11-18T13:00:00Z'))        // a Wednesday, 08:00 in New York: before the open
  Object.assign(st, { asked: [], from: {} })
  __resetHandoffGroupsForTests()
  __resetSwitchSpeedForTests()
  setViewShowExtended(false)
  scope = { board: 1 }
  frames = []
  clock = 0
  pressAt = null
  __setSwitchClockForTests(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
})
afterEach(() => {
  __resetScopeForTests(scope)
  __resetSwitchSpeedForTests()
  setViewShowExtended(false)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function Chart({ s, tf, member, ext }) {
  const shown = useSymbolHandoff(s, tf, { group: G, scope, member, showExtended: ext })
  useLayoutEffect(() => { recordPaint(shown, tf, 100, 'full', member) }, [shown, tf, member])
  return <span>{shown}</span>
}
function Board({ charts }) {
  const [sym, setSym] = useState('AAA')
  const next = (e) => { pressAt = e.nativeEvent.timeStamp; const to = e.nativeEvent.key === 'ArrowDown' ? 'BBB' : 'CCC'; beginGroupSwitch(scope, G, to); setSym(to) }
  return <><ul data-testid="list" tabIndex={0} onKeyDown={next} />{charts.map((c, i) => <Chart key={i} s={sym} {...c} />)}</>
}
async function drawn(ms = 20) {
  await act(async () => {})
  clock = pressAt + ms
  frames.splice(0).forEach((cb) => cb(clock))
}
/** The `ethp` rows one press on a board of `charts` leaves, as names: `['copy@ext']`, or null for a report without any. */
async function pressed(charts, key = 'ArrowDown') {
  const view = render(<Board charts={charts} />)
  st.asked.length = 0
  fireEvent.keyDown(view.getByTestId('list'), { key })
  await drawn()
  const got = takeSwitchCounts()
  view.unmount()
  expect(got.cells, 'NON-VACUITY: the switch was counted').toHaveLength(1)
  return got.ethp ? got.ethp.map((r) => `${SWITCH_ETHP[r[0]]}@${r[1] ? 'rth' : 'ext'}`) : null
}
const M = (i) => ({ id: i })

describe('what the page says an extended chart was drawn from', () => {
  it('an extended chart: what the store holds for the symbol and timeframe it drew', async () => {
    st.from = { 'BBB:5': 'copy', 'CCC:5': 'joined' }
    expect(await pressed([{ tf: '5', member: M(1), ext: true }])).toEqual(['copy@ext'])
    expect(st.asked).toEqual(['BBB:5'])
    expect(await pressed([{ tf: '5', member: M(1), ext: true }], 'ArrowUp')).toEqual(['joined@ext'])
    expect(await pressed([{ tf: '15', member: M(1), ext: true }])).toEqual(['none@ext'])
    vi.setSystemTime(new Date('2026-11-18T15:00:00Z'))      // 10:00 in New York
    __resetSwitchSpeedForTests()                             // (the instrument asks the session at most every 30 s)
    __setSwitchClockForTests(() => clock)
    expect(await pressed([{ tf: '5', member: M(1), ext: true }])).toEqual(['copy@rth'])
  })

  it("a regular-hours chart is never asked, whatever the store holds or the page's other charts show", async () => {
    st.from = { 'BBB:5': 'copy', 'BBB:60': 'copy' }
    setViewShowExtended(true)
    expect(await pressed([{ tf: '5', member: M(1), ext: false }])).toBeNull()
    expect(await pressed([{ tf: '60', member: M(1), ext: false }])).toBeNull()
    expect(st.asked).toEqual([])
    // ...and beside an extended chart it says nothing: the extended one's word is the group's
    expect(await pressed([{ tf: '5', member: M(1), ext: false }, { tf: '60', member: M(2), ext: true }])).toEqual(['copy@ext'])
    expect(st.asked).toEqual(['BBB:60'])
  })

  it("a chart's session is its own word, a ref read at the paint; with none, the page's", async () => {
    st.from = { 'BBB:5': 'copy' }
    const ref = { current: true }
    expect(await pressed([{ tf: '5', member: M(1), ext: ref }])).toEqual(['copy@ext'])
    ref.current = false
    expect(await pressed([{ tf: '5', member: M(1), ext: ref }])).toBeNull()
    expect(await pressed([{ tf: '5', member: M(1), ext: undefined }])).toBeNull()
    setViewShowExtended(true)
    expect(await pressed([{ tf: '5', member: M(1), ext: undefined }])).toEqual(['copy@ext'])
  })

  it('a pair counts as its weaker chart; the daily chart of a pair says nothing', async () => {
    st.from = { 'BBB:1': 'copy', 'BBB:60': 'none' }
    expect(await pressed([{ tf: '1', member: M(1), ext: true }, { tf: '60', member: M(2), ext: true }])).toEqual(['none@ext'])
    expect(await pressed([{ tf: '1', member: M(1), ext: true }, { tf: 'D', member: M(2), ext: true }])).toEqual(['copy@ext'])
  })

  it('no copy answers the 24-hour view or a chart at a date: not asked', async () => {
    st.from = { 'BBB:5': 'copy' }
    const letGo = holdOvernightView()
    expect(await pressed([{ tf: '5', member: M(1), ext: true }])).toBeNull()
    letGo()
    const dated = M(1)
    noteMemberDate(dated, { rightMs: Date.UTC(2026, 8, 1), offset: 0, width: 200, tf: '5' })
    expect(await pressed([{ tf: '5', member: dated, ext: true }])).toBeNull()
    expect(st.asked).toEqual([])
    noteMemberDate(dated, null)
    expect(await pressed([{ tf: '5', member: dated, ext: true }]), 'CONTROL: back at the present').toEqual(['copy@ext'])
  })

  it("a chart's own timeframe press names that chart's session too, on a board with no linked group", async () => {
    st.from = { 'AAA:15': 'copy' }
    const member = M(1)
    function Solo({ tf }) {
      useSymbolHandoff('AAA', tf, { member, showExtended: true })
      useLayoutEffect(() => { recordPaint('AAA', tf, 100, 'full', member) }, [tf])
      return <button data-testid="tf" onClick={(e) => { pressAt = e.nativeEvent.timeStamp; chartPress('tf', member, '15') }} />
    }
    const view = render(<Solo tf="5" />)
    st.asked.length = 0
    fireEvent.click(view.getByTestId('tf'))
    view.rerender(<Solo tf="15" />)
    await drawn()
    expect(st.asked).toEqual(['AAA:15'])
    expect(takeSwitchCounts().ethp.map((r) => SWITCH_ETHP[r[0]])).toEqual(['copy'])
  })

  it('a chart nobody has heard of: the page\'s session, and never a throw', () => {
    st.from = { 'AAA:5': 'copy' }
    expect(extCopyOf(M(9), 'AAA', '5')).toBeNull()
    setViewShowExtended(true)
    expect(extCopyOf(M(9), 'AAA', '5')).toBe('copy')
  })
})
