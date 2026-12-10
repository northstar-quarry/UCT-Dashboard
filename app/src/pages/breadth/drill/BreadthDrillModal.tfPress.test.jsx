/* A TIMEFRAME PRESS IN THE DRILL RENDERS ITS OWN CHART, NOT THE WINDOW, BEFORE THE FRAME THAT SHOWS IT (2026-12-10).
 *
 * Production sweep 2026-12-10: the chart drew the new timeframe 8 to 12 ms after the press and the frame came at 73-157 ms.
 * Between the two the whole window, its list, and the warm of that list at the new timeframe ran: the press wrote the
 * board at once, and the group's timeframe was React state of the window. /charts has neither.
 *
 *   T1 (red first) before the frame: the chart shows the press; no list, no widget host and no other reader rendered
 *   T2 after the frame: the board holds it, the list reads it, and a widget that reads no timeframe did not render
 *   T3 (red first against a queue with no flush) the window closed before the frame: the press is saved
 *   T4 an options write made from before the press does not lose it
 *   T5 a chart that is not one of the board's widgets writes through its own host, at once
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import { useEffect } from 'react'

const N = vi.hoisted(() => ({ list: 0, listTf: [], plain: 0, host: 0, frames: [], opts: null, ws: null }))
vi.mock('../../../utils/afterPaint', () => ({
  MAX_WAIT_MS: 250,
  afterPaint: (fn) => { N.frames.push(fn); return () => { const i = N.frames.indexOf(fn); if (i >= 0) N.frames.splice(i, 1); return i >= 0 } },
}))
const setPref = vi.fn()
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref }) }))
vi.mock('../../charts/popout/PopoutWindow', () => ({ default: () => null }))
vi.mock('../../charts/popout/PopoutShell', () => ({ default: ({ children }) => children }))
vi.mock('../../charts/WidgetHost', async () => {
  const { memo } = await import('react')
  const { useWorkspace } = await import('../../charts/WorkspaceContext')
  const { usePressedTf } = await import('../../charts/widgets/usePressedTf')
  // (the list's body: takes the group's timeframe, as BreadthDrillList does)
  const List = memo(function List({ color }) {
    const { groupTfs } = useWorkspace()
    N.list += 1
    N.listTf.push(groupTfs[color])
    return <span data-testid="list-tf">{groupTfs[color]}</span>
  })
  // (a widget that reads the workspace and no timeframe)
  const Plain = memo(function Plain() { useWorkspace(); N.plain += 1; return null })
  const Chart = ({ widget, onOptsChange }) => {
    const ws = useWorkspace()
    const { tf, setTf } = usePressedTf({ opts: widget.opts, tfKey: 'main', chartId: widget.id, onOptsChange, pressChartTf: ws.pressChartTf })
    useEffect(() => { ws.setGroupTf(widget.color, tf) }, [ws, widget.color, tf])
    useEffect(() => ws.registerGroupTf(widget.color, 'c', tf), [ws, widget.color, tf])
    useEffect(() => { N.ws = ws; N.opts = widget.opts })
    return (
      <>
        <span data-testid="chart-tf">{tf}</span>
        <button data-testid="press-W" onClick={() => setTf('W')}>W</button>
        <button data-testid="other-write" onClick={() => onOptsChange({ ...widget.opts, dock: 'x' })}>dock</button>
      </>
    )
  }
  return {
    default: (props) => {
      N.host += 1
      return props.widget.type === 'chart' ? <Chart {...props} /> : <><List color={props.widget.color} /><Plain /></>
    },
  }
})

import BreadthDrillModal from './BreadthDrillModal'
import { DRILL_BOARD_PREF } from './drillBoardPrefs'

const DRILL = { items: [{ t: 'AEHR', pct: 13.1 }], label: 'Up 4%+', date: '2026-09-04' }
const paint = () => act(() => { for (const fn of N.frames.splice(0)) fn() })
const press = (id) => act(() => { screen.getByTestId(id).click() })
const open = () => {
  const r = render(<BreadthDrillModal drill={DRILL} onClose={() => {}} />)
  paint()
  Object.assign(N, { list: 0, listTf: [], plain: 0, host: 0 })
  return r
}
const savedTf = () => JSON.parse(setPref.mock.calls.filter(([k]) => k === DRILL_BOARD_PREF).at(-1)[1]).widgets.find((w) => w.id === 'drill-chart').opts.tf

beforeEach(() => { setPref.mockClear(); N.frames.length = 0 })
afterEach(cleanup)

describe('a timeframe press in the breadth drill', () => {
  it('shows on its own chart with no render of the window, the list or any other widget', () => {
    open()
    expect(screen.getByTestId('chart-tf').textContent).toBe('D')
    press('press-W')
    expect(screen.getByTestId('chart-tf').textContent).toBe('W')
    expect({ host: N.host, list: N.list, plain: N.plain }).toEqual({ host: 0, list: 0, plain: 0 })
    expect(N.opts.tf || 'D').toBe('D')
  })

  it('reaches the board and the list after the frame, and renders no widget that reads no timeframe', () => {
    open()
    press('press-W')
    paint()
    expect(N.opts.tf).toBe('W')
    expect(screen.getByTestId('chart-tf').textContent).toBe('W')
    expect(screen.getByTestId('list-tf').textContent).toBe('W')
    expect(N.listTf).toEqual(['W'])
    expect(N.plain).toBe(0)
  })

  it('is saved when the window closes before the frame', () => {
    const { unmount } = open()
    press('press-W')
    unmount()
    expect(savedTf()).toBe('W')
  })

  it('an options write made from before it does not lose it', () => {
    open()
    press('press-W')
    press('other-write')
    paint()
    expect(N.opts).toMatchObject({ tf: 'W', dock: 'x' })
  })

  it('only a chart of this board is taken by the queue', () => {
    open()
    expect(N.ws.pressChartTf('somewhere-else', 'main', 'D', 'W')).toBe(false)
    act(() => { expect(N.ws.pressChartTf('drill-chart', 'main', 'D', '60')).toBe(true) })
    paint()
    expect(N.opts.tf).toBe('60')
  })
})
