// P0.2 -- the chart toolbar leads with Draw, Plan and Replay; the rest lives in the card's one "…".
//
// The chart embed in a note had 14 controls in one row and the flagship Plan action was lost
// among them. The row now holds Draw/Done, Plan and Replay; every other action is one menu away, with
// its guard and its effect unchanged, in words that say what it does.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'

vi.mock('@tiptap/react', async (orig) => ({ ...(await orig()), NodeViewWrapper: (props) => <div {...props} /> }))
vi.mock('../../lib/embedArchive', async (orig) => ({
  ...(await orig()),
  captureElementPng: vi.fn(async () => null),
  storeFallbackImage: vi.fn(async () => ({ url: '/x.png' })),
  kickSnapshotWarm: vi.fn(),
}))
vi.mock('./ChartEmbed', () => ({ default: () => <div data-testid="chart-embed-stub" /> }))
vi.mock('./ChartPlanPanel', () => ({ default: () => <div data-testid="plan-panel-stub" /> }))

import WidgetEmbedView from './WidgetEmbedView'
import { LIVE_EMBEDS_PER_ENTRY, buildWidgetEmbedAttrs } from '../../lib/widgetEmbedCore'
import { menuButton, menuRow, menuRows, pressRow, queryRow, rowNames } from '../../lib/testing/card.testkit'

const nowSec = Math.floor(Date.now() / 1000)
const chartAttrs = () => buildWidgetEmbedAttrs('chart', { symbol: 'NVDA', tf: 'D', to: nowSec })
const editor = () => ({ isEditable: true, storage: { uctJournalWidgets: { noteId: 'note-9' } }, on() {}, off() {} })

let RealIO
beforeAll(() => {
  RealIO = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb }
    observe() { this.cb([{ isIntersecting: true }], this) }
    unobserve() {}
    disconnect() {}
  }
})
afterAll(() => { globalThis.IntersectionObserver = RealIO })
beforeEach(() => { __resetNotebookFlags() })
afterEach(() => __resetNotebookFlags())

async function renderChartEmbed({ planOn = true, deleteNode } = {}) {
  latchNotebookFlags({ notebook_chart_plan_enabled: planOn })
  const updateAttributes = vi.fn()
  render(
    <WidgetEmbedView
      node={{ attrs: chartAttrs() }} selected={false} editor={editor()}
      updateAttributes={updateAttributes} deleteNode={deleteNode}
    />,
  )
  await screen.findByTestId('chart-embed-stub')
  return { updateAttributes }
}

const MOVED = ['Live prices', 'Show up to today', 'Open in Charts', 'Copy my drawings from Charts', 'Half width', 'Show Draw, Plan and Replay',
  'Freeze', 'Refresh the saved picture', 'Remove']

describe('the chart toolbar folds the rarely-used actions under the card\'s "…"', () => {
  it('the row holds Draw, Plan and Replay with words, and folds the rest into the menu', async () => {
    await renderChartEmbed()
    const bar = screen.getByRole('toolbar', { name: 'Chart tools' })
    const names = within(bar).getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent.trim())
    expect(names).toEqual(['Draw', 'Plan', 'Replay', 'Options for this card'])
    expect(within(bar).queryByRole('link')).toBeNull()
    expect(rowNames()).toEqual(MOVED)
  })

  it('the "…" says it opens a menu, carries the tour anchor, and is the card\'s only one', async () => {
    await renderChartEmbed()
    const more = menuButton()
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(more.getAttribute('data-tour')).toBe('chart-embed-more')
    expect(document.querySelectorAll('[aria-haspopup="menu"]')).toHaveLength(1)
    fireEvent.click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
  })

  it('what is on or off is a tick that says which: live prices, today\'s view, half width, the tools, freeze', async () => {
    await renderChartEmbed()
    // chart is liveCapable and starts as a snapshot, at full width
    const ticks = Object.fromEntries(['Live prices', 'Show up to today', 'Half width', 'Show Draw, Plan and Replay', 'Freeze']
      .map((name) => [name, menuRow(name).getAttribute('aria-checked')]))
    expect(ticks).toEqual({ 'Live prices': 'false', 'Show up to today': 'false', 'Half width': 'false', 'Show Draw, Plan and Replay': 'true', Freeze: 'false' })
  })

  it('Open in Charts goes to this ticker and timeframe', async () => {
    const assign = vi.fn()
    const real = window.location
    Object.defineProperty(window, 'location', { configurable: true, writable: true, value: { ...real, assign } })
    try {
      await renderChartEmbed()
      pressRow('Open in Charts')
      expect(assign).toHaveBeenCalledWith('/charts?sym=NVDA&tf=D')
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, writable: true, value: real })
    }
  })

  it('a moved action still runs from the menu (Freeze), and choosing closes it', async () => {
    const { updateAttributes } = await renderChartEmbed()
    pressRow('Freeze')
    expect(updateAttributes).toHaveBeenCalledWith({ frozen: true })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a chart whose Draw, Plan and Replay were put away brings them back with the same tick', async () => {
    await renderChartEmbed()
    pressRow('Show Draw, Plan and Replay')
    for (const name of ['Draw', 'Plan', 'Replay']) expect(screen.queryByRole('button', { name })).toBeNull()
    pressRow('Show Draw, Plan and Replay')
    for (const name of ['Draw', 'Plan', 'Replay']) expect(screen.getByRole('button', { name })).toBeTruthy()
  })

  it('Remove runs the block\'s own delete', async () => {
    const deleteNode = vi.fn()
    await renderChartEmbed({ deleteNode })
    pressRow('Remove')
    expect(deleteNode).toHaveBeenCalledTimes(1)
  })

  it('Plan and Replay stay in the row (and the menu does not duplicate them)', async () => {
    await renderChartEmbed()
    for (const name of ['Draw', 'Plan', 'Replay']) expect(queryRow(name)).toBeUndefined()
  })

  it('every moved control keeps its guard: "Show up to today" needs an anchored snapshot', async () => {
    // `to: null` is the explicit rolling-window opt-out: a chart with no frozen window has
    // nothing to peek past. (Omitting `to` would not do: the builder stamps today's date.)
    latchNotebookFlags({ notebook_chart_plan_enabled: true })
    const attrs = buildWidgetEmbedAttrs('chart', { symbol: 'NVDA', tf: 'D', to: null })
    render(<WidgetEmbedView node={{ attrs }} selected={false} editor={editor()} updateAttributes={vi.fn()} />)
    await screen.findByTestId('chart-embed-stub')
    expect(queryRow('Show up to today')).toBeUndefined()
    expect(menuRow('Freeze')).toBeTruthy()
  })
})

describe('the menu reads as a menu (E1, E3) and answers the keyboard (E2)', () => {
  it('a line stands directly above the danger row', async () => {
    await renderChartEmbed()
    const rows = menuRows()
    expect(rows.at(-1)).toHaveTextContent('Remove')
    expect(rows.at(-1)).toHaveAttribute('data-line')
    expect(rows.at(-1)).toHaveAttribute('data-danger')
    expect(rows.filter((r) => r.hasAttribute('data-danger'))).toHaveLength(1)
  })

  it('a chart that cannot go live says how many can, instead of doing nothing', async () => {
    latchNotebookFlags({ notebook_chart_plan_enabled: true })
    const full = { ...editor(), state: { doc: { descendants: (each) => { for (let i = 0; i < 50; i += 1) each({ type: { name: 'widgetEmbed' }, attrs: { mode: 'live' } }) } } } }
    const updateAttributes = vi.fn()
    render(<WidgetEmbedView node={{ attrs: chartAttrs() }} selected={false} editor={full} updateAttributes={updateAttributes} />)
    await screen.findByTestId('chart-embed-stub')
    pressRow('Live prices')
    expect(updateAttributes).not.toHaveBeenCalled()
    expect(screen.getByText(`A note can hold ${LIVE_EMBEDS_PER_ENTRY} charts with live prices.`)).toHaveAttribute('role', 'status')
  })

  it('a press on the open "…" dragged off before release does not swallow the next keyboard activation', async () => {
    await renderChartEmbed()
    const more = menuButton()
    fireEvent.click(more)
    await screen.findByRole('menu')
    // press on the open button, then the pointer leaves and is released elsewhere: no click follows the press
    fireEvent.pointerDown(more)
    fireEvent.mouseDown(more)
    fireEvent.pointerUp(document.body)
    fireEvent.mouseUp(document.body)
    // a keyboard Enter/Space on a button arrives as a click with no press before it: it closes what is open, then opens
    fireEvent.click(more)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(more)
    expect(await screen.findByRole('menu')).toBeTruthy()
  })

  it('control: a whole press and release on the open "…" closes it and keeps it closed', async () => {
    await renderChartEmbed()
    const more = menuButton()
    fireEvent.click(more)
    await screen.findByRole('menu')
    fireEvent.pointerDown(more)
    fireEvent.mouseDown(more)
    fireEvent.pointerUp(more)
    fireEvent.mouseUp(more)
    fireEvent.click(more)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a press anywhere else closes it; Escape closes it and gives the focus back', async () => {
    await renderChartEmbed()
    const more = menuButton()
    fireEvent.click(more)
    await screen.findByRole('menu')
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(more)
    const rows = menuRows()
    expect(document.activeElement).toBe(rows[0])
    fireEvent.keyDown(rows[0], { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(more)
  })
})
