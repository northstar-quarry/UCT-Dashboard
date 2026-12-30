// Audit 2026-11-05, spec S3: a chart widget that is safe and adjustable. The chart's header carries
// a ticker button (the Charts page's SymbolSearch) and its timeframe; whether it follows the market is a tick in
// the card's "…"; a key typed over the selected chart opens the ticker search with that key instead of
// replacing the chart (the editor half is railed in lib/widgetEmbedTypeToSearch.test.jsx).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { forwardRef, useImperativeHandle } from 'react'
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'

vi.mock('@tiptap/react', async (orig) => ({ ...(await orig()), NodeViewWrapper: forwardRef((props, ref) => <div ref={ref} {...props} />) }))
vi.mock('../../lib/embedArchive', async (orig) => ({
  ...(await orig()),
  captureElementPng: vi.fn(async () => null),
  storeFallbackImage: vi.fn(async () => ({ url: '/x.png' })),
  kickSnapshotWarm: vi.fn(),
}))
// The chart, as a stub that keeps the doors the frame hands its header and answers a typed key.
const chart = vi.hoisted(() => ({ props: null, typed: [] }))
vi.mock('./ChartEmbed', async () => {
  const { forwardRef: fwd, useImperativeHandle: handle } = await import('react')
  return { default: fwd(function ChartStub(props, ref) {
    chart.props = props
    handle(ref, () => ({ openSettings: () => {}, openSymbolSearch: (t) => { chart.typed.push(t); return true } }))
    return <div data-testid="chart-embed-stub" />
  }) }
})
const touch = vi.hoisted(() => ({ on: false }))
vi.mock('../../../../hooks/useBreakpoint', async (orig) => ({ ...(await orig()), useIsTouch: () => touch.on }))
vi.mock('./ChartPlanPanel', () => ({ default: () => <div data-testid="plan-panel-stub" /> }))
// The Charts page's SymbolSearch, as a stub that shows what `openWith` was asked and can pick.
const opened = vi.hoisted(() => ({ with: [] }))
vi.mock('../../../../components/chart/SymbolSearch', () => ({
  default: forwardRef(function Stub({ sym, onSymbolChange, ariaLabel }, ref) {
    useImperativeHandle(ref, () => ({ openWith: (t) => opened.with.push(t) }))
    return <button type="button" aria-label={ariaLabel} onClick={() => onSymbolChange('AMD')}>{sym}</button>
  }),
}))

import WidgetEmbedView, { chartTfWord } from './WidgetEmbedView'
import { buildWidgetEmbedAttrs } from '../../lib/widgetEmbedCore'
import { CHART_EMBED_TYPE_EVENT } from '../../lib/widgetEmbedNode'
import { choices, choose, chosen, menuRow, pressRow } from '../../lib/testing/card.testkit'

const nowSec = Math.floor(Date.now() / 1000)
const SAVED = { fallback: { url: '/x.png', w: 600, h: 300 } }     // its picture is stored
const chartAttrs = (extra = {}) => ({ ...buildWidgetEmbedAttrs('chart', { symbol: 'NVDA', tf: 'D', to: nowSec }), ...extra })
const editor = () => ({ isEditable: true, storage: { uctJournalWidgets: { noteId: 'n' } }, on() {}, off() {}, state: { doc: { descendants() {} } } })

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
beforeEach(() => { __resetNotebookFlags(); latchNotebookFlags({ notebook_chart_plan_enabled: true }); opened.with = []; chart.typed = []; touch.on = false })
afterEach(() => __resetNotebookFlags())

async function mount(attrs = chartAttrs()) {
  const updateAttributes = vi.fn()
  const view = render(<WidgetEmbedView node={{ attrs }} selected editor={editor()} updateAttributes={updateAttributes} />)
  await screen.findByTestId('chart-embed-stub')
  return { updateAttributes, root: view.container.querySelector('[data-widget-embed-view="chart"]') }
}

describe('S3: the chart header', () => {
  it('on a computer the chart\'s own header changes the ticker and timeframe; the toolbar repeats neither', async () => {
    const { updateAttributes } = await mount()
    expect(screen.queryByRole('button', { name: /Chart ticker/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Timeframe: / })).toBeNull()
    expect(chart.props.ownHead).toBe(false)
    act(() => chart.props.onSymbolChange('AMD'))
    expect(updateAttributes.mock.calls[0][0]).toMatchObject({ params: { symbol: 'AMD', tf: 'D' }, fallback: null })
    act(() => chart.props.onTfChange('W'))
    expect(updateAttributes.mock.calls[1][0]).toMatchObject({ params: { symbol: 'NVDA', tf: 'W' }, fallback: null })
  })

  it('a custom timeframe favourite is refused in words, and nothing is written', async () => {
    const { updateAttributes } = await mount()
    act(() => chart.props.onTfChange(null))     // ChartEmbed's word for a custom one
    expect(updateAttributes).not.toHaveBeenCalled()
    expect(screen.getByText('A note chart uses the standard timeframes, 1m to 1M.')).toBeInTheDocument()
  })

  it('the timeframes a note takes are exactly the chart\'s native ones (a list of its own, for the first-open budget)', async () => {
    const { NATIVE_TFS } = await vi.importActual('../../../../components/chart/timeframes')
    touch.on = true
    const { updateAttributes } = await mount(chartAttrs(SAVED))
    expect(chosen('Timeframe')).toBe('1D')
    expect(choices('Timeframe')).toEqual(['1m', '5m', '15m', '30m', '1h', '1D', '1W', '1M'])
    expect(choices('Timeframe').sort()).toEqual([...NATIVE_TFS].map(chartTfWord).sort())
    choose('Timeframe', '1W')
    expect(updateAttributes.mock.calls[0][0]).toMatchObject({ params: { symbol: 'NVDA', tf: 'W' }, fallback: null })
  })

  it('on the touch tier the row above the plot is the chart\'s only header, except while its picture is taken', async () => {
    touch.on = true
    await mount(chartAttrs(SAVED))
    expect(chart.props.ownHead).toBe(true)
    cleanup()
    // The picture is what a reader without the chart sees, so it is taken with the chart's own header on it.
    await mount(chartAttrs())
    expect(chart.props.ownHead).toBe(false)
    expect(screen.queryByRole('button', { name: /Chart ticker/ })).toBeNull()
  })

  it('a frozen chart\'s header offers no switch', async () => {
    await mount(chartAttrs({ frozen: true }))
    expect(chart.props).toMatchObject({ onSymbolChange: null, onTfChange: null })
  })

  it('a settings edit made on the chart clears its stale image once, and stores no settings in the note', async () => {
    const { updateAttributes } = await mount(chartAttrs({ fallback: { url: '/old.png' } }))
    act(() => chart.props.onLookEdited())
    expect(updateAttributes.mock.calls).toEqual([[{ fallback: null }]])
    expect(chart.props).not.toHaveProperty('onStoreSettings')
  })

  it('on the touch tier the toolbar has a ticker button that changes the ticker, clearing the old archive', async () => {
    touch.on = true
    const { updateAttributes } = await mount(chartAttrs(SAVED))
    fireEvent.click(await screen.findByRole('button', { name: 'Chart ticker, NVDA. Change it' }))
    expect(updateAttributes).toHaveBeenCalledTimes(1)
    const patch = updateAttributes.mock.calls[0][0]
    expect(patch.params.symbol).toBe('AMD')
    expect(patch.params.tf).toBe('D')
    expect(patch.fallback).toBeNull()
  })

  it('a chart with drawings is never moved to another ticker, and says why', async () => {
    const { updateAttributes } = await mount(chartAttrs({ annotations: [{ id: 'l1', role: 'stop', price: 196 }] }))
    act(() => chart.props.onSymbolChange('AMD'))
    expect(updateAttributes).not.toHaveBeenCalled()
    expect(screen.getByText('This chart has drawings on NVDA. Insert a new chart for AMD.')).toBeInTheDocument()
  })

  it('"Live prices" is a tick in the card\'s menu, with the same setter as before; the header says the day it stops at', async () => {
    const { updateAttributes, root } = await mount()
    expect(root.querySelector('[data-card-stamp]').textContent).toMatch(/^as of [A-Z][a-z]{2} \d{1,2}, \d{4}$/)
    expect(menuRow('Live prices')).toHaveAttribute('aria-checked', 'false')
    pressRow('Live prices')
    expect(updateAttributes).toHaveBeenCalledWith({ mode: 'live' })
    cleanup()
    const live = await mount(chartAttrs({ mode: 'live' }))
    expect(live.root.querySelector('[data-card-stamp]').textContent).toBe('Live')
    expect(menuRow('Live prices')).toHaveAttribute('aria-checked', 'true')
    pressRow('Live prices')
    expect(live.updateAttributes).toHaveBeenCalledWith({ mode: 'snapshot' })
  })

  it('a key typed over the selected chart opens the ticker search with that key', async () => {
    const { root } = await mount()
    act(() => { root.dispatchEvent(new CustomEvent(CHART_EMBED_TYPE_EVENT, { bubbles: true, detail: { text: 'A' } })) })
    await waitFor(() => expect(chart.typed).toEqual(['A']))
  })

  it('...and on the touch tier it opens the toolbar\'s search', async () => {
    touch.on = true
    const { root } = await mount(chartAttrs(SAVED))
    await screen.findByRole('button', { name: /Chart ticker/ })
    act(() => { root.dispatchEvent(new CustomEvent(CHART_EMBED_TYPE_EVENT, { bubbles: true, detail: { text: 'A' } })) })
    await waitFor(() => expect(opened.with).toEqual(['A']))
  })
})

// ⛔ Fix round 1 (review finding 4): the spec's hint line while the chart is selected.
describe('fix round 1: a selected chart says what keys do', () => {
  it('shows the hint while selected, politely announced, and not when unselected', async () => {
    await mount()
    const hint = screen.getByText('Selected · type a ticker to switch it (for example A, M, D) · Del removes the chart · Esc back to writing')
    expect(hint.closest('[aria-live="polite"]')).not.toBeNull()
    cleanupAndRemountUnselected()
  })
})

function cleanupAndRemountUnselected() {
  document.body.innerHTML = ''
  render(<WidgetEmbedView node={{ attrs: chartAttrs() }} selected={false} editor={editor()} updateAttributes={vi.fn()} />)
  expect(screen.queryByText(/Esc back to writing/)).toBeNull()
}

// Fix round 1 (review minor 12): a frozen chart has no toolbar, so its "this chart is fixed"
// message was written where nothing shows it, and the typed key just vanished.
describe('typing over a frozen chart says why nothing happened (fix round 1)', () => {
  it('shows the message on the chart itself', async () => {
    const { root } = await mount(chartAttrs({ frozen: true }))
    act(() => { root.dispatchEvent(new CustomEvent(CHART_EMBED_TYPE_EVENT, { bubbles: true, detail: { text: 'A' } })) })
    expect(await screen.findByText('This chart is fixed. Insert a new chart for another ticker.')).toBeInTheDocument()
    expect(opened.with).toEqual([])
  })
})

// Fix round 2 (re-review N6): a live region inserted WITH its words is generally not announced. The
// hint's region is there, empty, from the start; selecting the chart fills the same element.
describe('fix round 2: the hint region is mounted empty, then filled', () => {
  it('the same polite region is present before selection and receives the words on selection', async () => {
    const attrs = chartAttrs()
    const view = render(<WidgetEmbedView node={{ attrs }} selected={false} editor={editor()} updateAttributes={vi.fn()} />)
    await screen.findAllByTestId('chart-embed-stub')
    const root = view.container.querySelector('[data-widget-embed-view="chart"]')
    const region = root.querySelector('[data-chart-hint][aria-live="polite"]')
    expect(region).not.toBeNull()
    expect(region.textContent).toBe('')
    view.rerender(<WidgetEmbedView node={{ attrs }} selected editor={editor()} updateAttributes={vi.fn()} />)
    expect(root.querySelector('[data-chart-hint][aria-live="polite"]')).toBe(region)
    expect(region.textContent).toMatch(/Esc back to writing/)
  })
})
