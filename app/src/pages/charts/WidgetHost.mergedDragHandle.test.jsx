// (2026-12-22) THE MERGED BOARD'S DRAG IS THE WIDGET'S OWN HEADER ROW. The overlay grip that sat on the chart toolbar
// is gone (ChartsWorkspace.mergedGrip.test.jsx); a fully-free merged widget still moves, by the row it wears on the
// board, and a click on any control in that row still acts (RGL's draggableCancel), so no control is ever under a
// drag handle that can take its click.
//   H1 a merged chart on the board keeps its integrated toolbar row as the handle (the chrome carries the class)
//   H2 a merged non-chart widget keeps its UCT header as the handle
//   H3 the chart row carries the handle; every control in it (date box, calendar caret, ▶, timeframes, symbol, window
//      buttons) is exempt by the board's draggableCancel, and the row keeps empty room that is not a control
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { render } from '@testing-library/react'
import { useContext } from 'react'
import { vi } from 'vitest'
import { WorkspaceContext } from './WorkspaceContext'
import { WidgetChromeContext } from './widgetChromeContext'
import WidgetHost from './WidgetHost'

const seen = vi.hoisted(() => ({ chrome: undefined }))
vi.mock('./widgets/ChartWidget', () => ({
  default: function ChartStub() {
    seen.chrome = useContext(WidgetChromeContext)
    return <div data-testid="body-chart" />
  },
}))
vi.mock('./widgets/WatchlistWidget', () => ({ default: () => <div data-testid="body-watchlist">WATCHLIST</div> }))
vi.mock('../../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('./widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('./widgets/ChartMarketClock', () => ({ default: () => null }))
import ChartIdentityRow from '../../components/chart/pane/ChartIdentityRow'

const HANDLE = 'charts-widget-drag-handle'
const here = path.dirname(fileURLToPath(import.meta.url))
const workspaceSrc = fs.readFileSync(path.join(here, 'ChartsWorkspace.jsx'), 'utf8')
// the board's own cancel selector, read from the source so this rail follows it
const CANCEL = /draggableCancel="([^"]+)"/.exec(workspaceSrc)?.[1]

const wsValue = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
// exactly as ChartsWorkspace renderGrid renders a board widget
const onBoard = (widget, merged) => (
  <WorkspaceContext.Provider value={wsValue}>
    <WidgetHost widget={widget} headerAtBottom={false} merged={merged} integratedChartHeader uctFrame
      onRemove={() => {}} onColorChange={() => {}} onOptsChange={() => {}} onReplaceWidget={() => {}} onPopOut={() => {}} />
  </WorkspaceContext.Provider>
)

test('NON-VACUITY: the board names this handle class and a cancel selector', () => {
  expect(workspaceSrc).toContain(`draggableHandle=".${HANDLE}"`)
  expect(CANCEL, 'draggableCancel not found in ChartsWorkspace.jsx').toBeTruthy()
})

test.each([true, false])('H1 a chart on the board (merged=%s) keeps its integrated toolbar row as the drag handle', (merged) => {
  seen.chrome = undefined
  render(onBoard({ id: 'c1', type: 'chart', color: 'A', opts: {} }, merged))
  expect(seen.chrome, 'the chart is not integrated: it has no toolbar row of the board').toBeTruthy()
  expect(seen.chrome.dragHandleClass, 'the chart toolbar row is not the drag handle').toBe(HANDLE)
})

test.each([true, false])('H2 a non-chart widget on the board (merged=%s) keeps its header as the drag handle', (merged) => {
  const { container } = render(onBoard({ id: 'w1', type: 'watchlist', color: 'A', opts: {} }, merged))
  expect(container.querySelector('[data-testid="body-watchlist"]')).toBeTruthy()
  expect(container.querySelectorAll(`.${HANDLE}`), 'the widget has no header to drag it by').toHaveLength(1)
})

test.each(['A', 'AAPL', 'BRK.B (Berkshire Hathaway Inc. Class B)'])('H3 the chart row (%s) is the handle and none of its controls can start a drag', (label) => {
  const styles = new Proxy({}, { get: (_, k) => String(k) })
  const { container } = render(
    <ChartIdentityRow sym="AAPL" displayLabel={label} logoSym={null} showClock={false} styles={styles}
      dragHandleClass={HANDLE}
      leftSlot={<button type="button" aria-label="Link color">dot</button>}
      middleSlot={(
        <div className="tfBar">
          <button type="button">1D</button><button type="button">1M</button>
          <input data-guide="chart.goToDate" aria-label="Go to date" />
          <button type="button" aria-label="Pick a date or year">▾</button>
          <button type="button" aria-label="Step forward">▶</button>
          <span role="button" tabIndex={0} className="charts-no-drag">menu</span>
        </div>
      )}
      rightSlot={<button type="button" aria-label="Close widget">x</button>}
    />,
  )
  const row = container.querySelector('[data-chrome="chart-head"]')
  expect(row.classList.contains(HANDLE), 'the chart row is not the drag handle').toBe(true)
  const controls = [...row.querySelectorAll('button, input, select, textarea, a, [role=button], [data-guide="chart.symbol"]')]
  expect(controls.length, 'NON-VACUITY: no controls rendered').toBeGreaterThanOrEqual(8)
  const draggable = controls.filter(el => !el.closest(CANCEL))
  expect(draggable.map(el => el.outerHTML.slice(0, 120)), 'a control in the row would start a drag').toEqual([])
  // the row itself is not exempt: its empty room still drags
  expect(row.closest(CANCEL), 'the whole row is exempt: nothing left to drag by').toBeNull()
})
