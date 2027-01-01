// Wave 13 lane 13I-2 — before and after: the entry-day chart beside the exit-day chart, each
// FROZEN with replayCutoff (the note chart's own freeze), with the plan's levels and the fills.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { applyPrivacy } from '../../../../lib/privacyMode'

const panes = []
vi.mock('../../../../components/chart/pane/ChartPane', () => ({
  default: (props) => { panes.push(props); return <div data-testid="pane" /> },
}))

const { default: TradeBeforeAfter, planPriceLines } = await import('./TradeBeforeAfter')

const respond = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) })
const DATA = {
  trade: { tradeId: 't1', tradeRef: 'id:t1', symbol: 'NVDA', side: 'Long', result: 'Win', shares: 100,
    entryPrice: 100, exitPrice: 110, entryDate: '2026-09-30T14:00:00Z', exitDate: '2026-10-02T15:00:00Z',
    entryDay: '2026-09-30', exitDay: '2026-10-02' },
  planStatus: 'linked',
  plan: { entry: 100, stop: 96, target: 112, noteId: 'n1', noteTitle: 'NVDA plan' },
  planChart: { asOf: '2026-09-29', setupTag: 'VCP', image: { url: '/img/a.png' } },
}

function renderIt() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <TradeBeforeAfter tradeId="t1" />
    </SWRConfig>,
  )
}

const open = () => fireEvent.click(screen.getByRole('button', { name: 'Before and after' }))

describe('TradeBeforeAfter', () => {
  afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks(); panes.length = 0 })

  it('plan levels become labelled dashed lines; a missing level is left out', () => {
    expect(planPriceLines({ entry: 100, stop: 96, target: null }).map((l) => [l.title, l.price, l.lineStyle]))
      .toEqual([['Plan entry', 100, 2], ['Plan stop', 96, 2]])
    expect(planPriceLines(null)).toEqual([])
  })

  it('renders nothing and fetches nothing with the gate off', () => {
    latchNotebookFlags({ notebook_visual_playbook_enabled: false })
    globalThis.fetch = vi.fn()
    const { container } = renderIt()
    expect(container.innerHTML).toBe('')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('reads nothing and draws no chart until it is opened; closing it keeps what is drawn', async () => {
    latchNotebookFlags({ notebook_visual_playbook_enabled: true })
    globalThis.fetch = vi.fn(() => respond(200, DATA))
    renderIt()
    const door = screen.getByRole('button', { name: 'Before and after' })
    expect(door).toHaveAttribute('aria-expanded', 'false')
    expect(globalThis.fetch).not.toHaveBeenCalled()
    open()
    expect((await screen.findAllByTestId('pane')).length).toBe(2)
    const reads = globalThis.fetch.mock.calls.length
    open()                                                     // closed again: out of sight, still built
    expect(door).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getAllByTestId('pane')[0]).not.toBeVisible()
    open()
    expect(screen.getAllByTestId('pane')[0]).toBeVisible()
    expect(globalThis.fetch.mock.calls.length).toBe(reads)
  })

  it('a read that failed says so in words, with the way to try again', async () => {
    latchNotebookFlags({ notebook_visual_playbook_enabled: true })
    globalThis.fetch = vi.fn(() => respond(500, {}))
    renderIt()
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('The two charts could not be loaded. Try again')
    globalThis.fetch = vi.fn(() => respond(200, DATA))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect((await screen.findAllByTestId('pane')).length).toBe(2)
  })

  it('the entry chart is frozen at the entry day and the exit chart at the exit day, both with the plan', async () => {
    latchNotebookFlags({ notebook_visual_playbook_enabled: true })
    globalThis.fetch = vi.fn(() => respond(200, DATA))
    renderIt()
    open()
    expect((await screen.findAllByTestId('pane')).length).toBe(2)
    const [before, after] = panes.slice(-2)
    expect(before.stockChartProps.replayCutoff).toBe('2026-09-30')
    expect(after.stockChartProps.replayCutoff).toBe('2026-10-02')
    for (const p of [before, after]) {
      expect(p.sym).toBe('NVDA')
      expect(p.stockChartProps.backgroundWarm).toBe(false)
      expect(p.stockChartProps.priceLines.map((l) => l.title)).toEqual(['Plan entry', 'Plan stop', 'Plan target'])
      // W5 (390px walk) FAIL, fixed: the shared scale-toggle (9px font) and the legend's
      // indicator-overflow chip both sit under --tap-min with two of these side by side at
      // phone width. Both are HOST chrome vetoes here, like hideJournalOverlay above.
      expect(p.stockChartProps.hideLegend).toBe(true)
      expect(p.stockChartProps.hideScaleToggle).toBe(true)
    }
    expect(before.stockChartProps.markers.map((m) => m.text)).toEqual(['BUY 100'])
    expect(after.stockChartProps.markers.map((m) => m.text)).toEqual(['BUY 100', 'SELL Win'])
    expect(screen.getByText(/Plan levels from “NVDA plan”: entry 100/)).toBeTruthy()
    expect(screen.getByAltText(/The chart in the plan note/).getAttribute('src')).toBe('/img/a.png')
  })

  it('the number of shares is not on the arrows while the figures are hidden', async () => {
    latchNotebookFlags({ notebook_visual_playbook_enabled: true })
    globalThis.fetch = vi.fn(() => respond(200, DATA))
    applyPrivacy(document.documentElement, true)
    try {
      renderIt()
      open()
      await screen.findAllByTestId('pane')
      expect(panes.at(-1).stockChartProps.markers.map((m) => m.text)).toEqual(['BUY', 'SELL Win'])
    } finally { cleanup(); applyPrivacy(document.documentElement, false) }
  })

  it('with no frozen plan, only the fills are drawn and it says so', async () => {
    latchNotebookFlags({ notebook_visual_playbook_enabled: true })
    globalThis.fetch = vi.fn(() => respond(200, { ...DATA, planStatus: 'none', plan: null, planChart: null }))
    renderIt()
    open()
    expect(await screen.findByText('No frozen plan for this trade, so only the fills are drawn.')).toBeTruthy()
    expect(panes.at(-1).stockChartProps.priceLines).toEqual([])
  })
})
