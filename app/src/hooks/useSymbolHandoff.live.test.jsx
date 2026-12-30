// The switch report's `live`, through the real handoff (2026-12-30): the page names where a chart stands with its running candle
// (liveCandleOf, handed to lib/switchSpeed at module load), in the hours and at the date THE CHART shows.
//
// Real: useSymbolHandoff, handoffGroups, the paint record, lib/switchSpeed. Stubbed: the device store's switch (off: this number does not
// depend on it) and the bar store, whose word on a chart's candle a test sets by symbol and timeframe.
import { render, fireEvent, act } from '@testing-library/react'
import { useLayoutEffect, useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => false }))
const st = vi.hoisted(() => ({ asked: [], at: {} }))
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true, lakePending: () => false, deepPending: () => false, holdsBars: () => true, heldRows: () => 0,
  devicePaints: () => true, deviceHold: () => null, deviceWarm: () => undefined, watch: () => null, askForDisplay: () => {},
  prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {},
  liveCandle: (sym, tf, o) => { st.asked.push([`${sym}:${tf}`, o]); return st.at[`${sym}:${tf}`] ?? null },
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))

import useSymbolHandoff from './useSymbolHandoff'
import { beginGroupSwitch, __resetHandoffGroupsForTests, __resetScopeForTests } from './handoffGroups'
import { recordPaint } from '../components/chart/paintLog'
import { noteMemberDate } from '../components/chart/viewDate'
import { SWITCH_LIVE, chartPress, takeSwitchCounts, __resetSwitchSpeedForTests, __setSwitchClockForTests } from '../lib/switchSpeed'

const G = 'charts:A'
let scope, frames, clock, pressAt
beforeEach(() => {
  Object.assign(st, { asked: [], at: {} })
  __resetHandoffGroupsForTests(); __resetSwitchSpeedForTests()
  scope = { board: 1 }; frames = []; clock = 0; pressAt = null
  __setSwitchClockForTests(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
})
afterEach(() => { __resetScopeForTests(scope); __resetSwitchSpeedForTests(); vi.unstubAllGlobals() })

function Chart({ s, tf, member, ext }) {
  const shown = useSymbolHandoff(s, tf, { group: G, scope, member, showExtended: ext })
  useLayoutEffect(() => { recordPaint(shown, tf, 100, 'full', member) }, [shown, tf, member])
  return <span>{shown}</span>
}
function Board({ charts }) {
  const [sym, setSym] = useState('AAA')
  const next = (e) => { pressAt = e.nativeEvent.timeStamp; beginGroupSwitch(scope, G, 'BBB'); setSym('BBB') }
  return <><ul data-testid="list" tabIndex={0} onKeyDown={next} />{charts.map((c, i) => <Chart key={i} s={sym} {...c} />)}</>
}
async function frame(ms) {
  await act(async () => {})
  clock = pressAt + ms
  frames.splice(0).forEach((cb) => cb(clock))
}
const M = (i) => ({ id: i })
const rows = () => (takeSwitchCounts()?.live || []).map((r) => [SWITCH_LIVE[r[2]], r.slice(3).findIndex((n) => n > 0)])

describe('the page\'s word on a chart\'s running candle', () => {
  it('each chart of the group in its own hours; the time runs until the last one has it', async () => {
    st.at = { 'BBB:5': 3, 'BBB:60': 1 }
    const view = render(<Board charts={[{ tf: '5', member: M(1), ext: false }, { tf: '60', member: M(2), ext: { current: true } }]} />)
    fireEvent.keyDown(view.getByTestId('list'), { key: 'ArrowDown' })
    await frame(20)
    expect(st.asked.map(([k, o]) => [k, o.showExtended, Math.round(o.ago)])).toEqual([['BBB:5', false, 20], ['BBB:60', true, 20]])
    st.at['BBB:60'] = 3
    await frame(70)
    expect(st.asked.at(-1)[0], 'only the one still waited for').toBe('BBB:60')
    expect(st.asked).toHaveLength(3)
    expect(rows()).toEqual([['picture', 1], ['candle', 6]])
  })

  it('a chart at a date names its window; a chart whose hours nobody named says so', async () => {
    const dated = M(1)
    noteMemberDate(dated, { rightMs: Date.UTC(2026, 8, 1), offset: 0, width: 200, tf: '5' })
    const view = render(<Board charts={[{ tf: '5', member: dated, ext: true }, { tf: '15', member: M(2), ext: undefined }]} />)
    fireEvent.keyDown(view.getByTestId('list'), { key: 'ArrowDown' })
    await frame(20)
    expect(st.asked[0][1].viewWindow, 'the store answers null for it').toBeTruthy()
    expect([st.asked[1][1].showExtended, st.asked[1][1].viewWindow]).toEqual([undefined, undefined])
    expect(rows(), 'neither had one to wait for').toEqual([])
  })

  it('a chart\'s own timeframe press, on a board with no linked group', async () => {
    st.at = { 'AAA:15': 1 }
    const member = M(1)
    function Solo({ tf }) {
      useSymbolHandoff('AAA', tf, { member, showExtended: true })
      useLayoutEffect(() => { recordPaint('AAA', tf, 100, 'full', member) }, [tf])
      return <button data-testid="tf" onClick={(e) => { pressAt = e.nativeEvent.timeStamp; chartPress('tf', member, '15') }} />
    }
    const view = render(<Solo tf="5" />)
    fireEvent.click(view.getByTestId('tf'))
    view.rerender(<Solo tf="15" />)
    await frame(18)
    st.at['AAA:15'] = 3
    await frame(45)
    expect(st.asked.map(([k, o]) => [k, o.showExtended])).toEqual([['AAA:15', true], ['AAA:15', true]])
    expect(rows()).toEqual([['picture', 1], ['candle', 4]])
  })
})
