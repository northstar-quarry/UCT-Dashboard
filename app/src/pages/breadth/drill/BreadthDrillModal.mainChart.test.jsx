/* BREADTH DRILL — the chart is the member's MAIN chart (owner 2026-12-20: "keep all of the breadth functions ... but the
 * visual for each user of their charts").
 *
 * The drill's chart widget draws the member's main /charts chart settings, never the board's own copy (the 11-09 "scan
 * template" a board saved before 12-20 still carries); a settings edit made in the drill goes to the main chart and the
 * board keeps only the rest of the chart's opts. The breadth machinery itself (the board, its list, modes, day tools) is
 * untouched: the board is stubbed here to the board it was handed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'

const STORED_TEMPLATE = { preset: 'uct', background: '#123456', marker: 'scan-template' }
// A LIGHT main chart (the owner's 12-20 report: the frame went cream under the app theme's pale text)
const MAIN = { preset: 'custom', background: '#fbf3c9', marker: 'main-chart' }
const H = vi.hoisted(() => ({ boards: [], onBoardChange: null, splits: [], ws: null }))

vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({
    prefs: {
      breadth_drill_board: JSON.stringify({
        widgets: [
          { id: 'drill-list', opts: {} },
          { id: 'drill-chart', opts: { tf: 'D', settings: { preset: 'uct', background: '#123456', marker: 'scan-template' }, scanTemplate: 'scan', look: { app: 'default', sig: 'x' } } },
        ],
      }),
    },
    setPref: () => {},
    loading: false,
    readFailed: false,
  }),
}))
vi.mock('../../../components/chart/pane/useFollowMainChart', () => ({
  default: () => ({
    mainSettings: MAIN,
    withMain: (w) => w,
    splitOpts: (opts) => { H.splits.push(opts); const { settings: _s, ...own } = opts || {}; return own },
  }),
}))
vi.mock('./BreadthDrillBoard', async () => {
  const { useContext } = await import('react')
  const { WorkspaceContext } = await import('../../charts/WorkspaceContext')
  return {
    default: function Board({ board, onBoardChange }) {
      H.ws = useContext(WorkspaceContext)
      H.boards.push(board); H.onBoardChange = onBoardChange; return <div data-testid="board" />
    },
  }
})
vi.mock('../../charts/popout/PopoutWindow', () => ({ default: () => null }))
vi.mock('../../charts/popout/PopoutShell', () => ({ default: ({ children }) => children }))
vi.mock('../../charts/WidgetHost', () => ({ default: () => null }))

import BreadthDrillModal from './BreadthDrillModal'

const DRILL = { items: [{ t: 'AEHR', pct: 13.1 }], label: 'Up 4%+', date: '2026-09-04' }
const chartOf = (board) => board.widgets.find((w) => w.id === 'drill-chart')

beforeEach(() => { H.boards = []; H.onBoardChange = null; H.splits = []; H.ws = null })

describe('the breadth drill chart draws the member\'s main chart', () => {
  it('CONTROL: the board renders with its chart widget', () => {
    render(<BreadthDrillModal drill={DRILL} onClose={() => {}} />)
    expect(H.boards.length).toBeGreaterThan(0)
    expect(chartOf(H.boards.at(-1))).toBeTruthy()
  })

  it('a board saved with the scan template draws the MAIN chart settings, not the template', () => {
    render(<BreadthDrillModal drill={DRILL} onClose={() => {}} />)
    const opts = chartOf(H.boards.at(-1)).opts
    expect(opts.settings).toBe(MAIN)
    expect(opts.scanTemplate).toBeUndefined()
    expect(opts.look).toBeUndefined()
    expect(opts.tf).toBe('D')   // the board's own chart opts stay
  })

  it('a settings edit in the drill goes to the main chart, and the board keeps only the rest', () => {
    render(<BreadthDrillModal drill={DRILL} onClose={() => {}} />)
    const edited = { ...MAIN, marker: 'member-edit' }
    act(() => {
      H.onBoardChange((b) => ({ ...b, widgets: b.widgets.map((w) => (w.id === 'drill-chart' ? { ...w, opts: { ...w.opts, settings: edited } } : w)) }))
    })
    expect(H.splits.some((o) => o.settings === edited)).toBe(true)
    const opts = chartOf(H.boards.at(-1)).opts
    expect(opts.settings).toBe(MAIN)   // stripped from the board: drawn from the main chart again
  })

  it('the window\'s frame (header strip, list) keeps the scan look; only the chart wears the light main chart', () => {
    const { container } = render(<BreadthDrillModal drill={DRILL} onClose={() => {}} />)
    const framed = [...container.querySelectorAll('[style]')].find((el) => el.style.getPropertyValue('--drill-canvas'))
    const frame = framed?.style.getPropertyValue('--drill-canvas')
    expect(frame).toBeTruthy()
    expect(frame.toLowerCase()).not.toBe('#fbf3c9')
    const byId = H.ws?.widgetCanvasById || {}
    expect(byId['drill-chart']?.canvas?.toLowerCase()).toBe('#fbf3c9')
    expect(byId['drill-list']?.canvas).toBe(frame)
  })
})
