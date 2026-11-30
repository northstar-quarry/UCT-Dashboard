// The board's chrome reads a widget's look from classes and attributes the components SET, never from a `:has()` over
// the widget's subtree (a typed press paid a 246 ms forced style recalc, trace 46274393172; the CSS side is railed in
// styles/hasOverBoardSubtree.test.js). These pin the setting side: a rule keyed on a mark nobody sets styles nothing.
import { render } from '@testing-library/react'
import { vi } from 'vitest'
import { WorkspaceContext } from './WorkspaceContext'
import WidgetHost from './WidgetHost'
import styles from './ChartsWorkspace.module.css'
import ChartIdentityRow from '../../components/chart/pane/ChartIdentityRow'

vi.mock('./widgets/ChartWidget', () => ({ default: () => <div data-testid="body-chart">CHART</div> }))
vi.mock('./widgets/WatchlistWidget', () => ({ default: () => <div data-testid="body-watchlist">WATCHLIST</div> }))

const ws = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }

function board(widget, props = {}) {
  const el = (w, p) => (
    <WorkspaceContext.Provider value={ws}>
      <div className="react-grid-item" data-testid="item">
        <WidgetHost widget={w} onRemove={() => {}} onColorChange={() => {}} uctFrame {...p} />
      </div>
    </WorkspaceContext.Provider>
  )
  const r = render(el(widget, props))
  return { ...r, item: () => r.getByTestId('item'), root: () => r.getByTestId('item').firstElementChild, again: (w, p) => r.rerender(el(w, p)) }
}

test('the class names exist (else every assertion below compares undefined)', () => {
  expect(styles.widgetHasChart).toBeTruthy()
  expect(styles.chartHeaderTopOneRow).toBeTruthy()
})

test('a UCT-framed widget marks its grid item; an integrated chart (no UCT frame) does not', () => {
  const b = board({ id: 'w1', type: 'watchlist', color: 'A', opts: {} })
  expect(b.item().hasAttribute('data-uct-frame')).toBe(true)
  expect(b.root().className).toContain(styles.widgetUct)
  b.again({ id: 'w1', type: 'chart', color: 'A', opts: {} }, { integratedChartHeader: true })
  expect(b.root().className).not.toContain(styles.widgetUct)
  expect(b.item().hasAttribute('data-uct-frame')).toBe(false)
})

test('a merged board marks its grid item, and unmounting clears both marks', () => {
  const b = board({ id: 'w2', type: 'watchlist', color: 'A', opts: {} }, { merged: true })
  expect(b.item().hasAttribute('data-uct-merged')).toBe(true)
  const item = b.item()
  b.unmount()
  expect(item.hasAttribute('data-uct-merged')).toBe(false)
  expect(item.hasAttribute('data-uct-frame')).toBe(false)
})

test('the widget root carries .widgetHasChart exactly while its active tab is a mounted chart', () => {
  const b = board({ id: 'w3', type: 'chart', color: 'A', opts: {} })
  expect(b.root().className).toContain(styles.widgetHasChart)
  b.again({ id: 'w3', type: 'watchlist', color: 'A', opts: {} })
  expect(b.root().className).not.toContain(styles.widgetHasChart)
  b.again({ id: 'w3', type: 'chart', color: 'A', opts: {} }, { mounted: false })
  expect(b.root().className).not.toContain(styles.widgetHasChart)
})

test('the identity row carries .chartHeaderTopOneRow exactly while the timeframe bar is its middle slot', () => {
  const wsStyles = styles
  const { container, rerender } = render(<ChartIdentityRow styles={wsStyles} middleSlot={<div className={wsStyles.tfBar} />} />)
  const top = () => container.querySelector('.' + wsStyles.chartHeaderTop)
  expect(top().className).toContain(wsStyles.chartHeaderTopOneRow)
  rerender(<ChartIdentityRow styles={wsStyles} middleSlot={null} />)
  expect(top().className).not.toContain(wsStyles.chartHeaderTopOneRow)
})
