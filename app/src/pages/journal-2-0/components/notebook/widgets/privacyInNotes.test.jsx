// Privacy mode (lib/privacyMode.js) inside a note, in the widget builder and on its examples: the member's own amounts are hidden there as they
// are on a board. Until 2026-12-31 all of them wrote every amount. A price is public and stays, and so do percents, R and counts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { applyPrivacy, PRIVACY_MASK } from '../../../../../lib/privacyMode'
import { widgetEmbedNode } from '../../../lib/notebookWidgets'
import { pressRow, queryRow } from '../../../lib/testing/card.testkit'
import { CARD_MENU } from '../CardMenu'
import PreviewPane from '../widgetBuilder/PreviewPane'
import MiniPreview from '../widgetBuilder/miniPreview'
import mini from '../widgetBuilder/ExamplesGallery.module.css'
import FIX from './__fixtures__/dedicatedPayloads.json'
import BuiltWidgetEmbed from './BuiltWidgetEmbed'
import GamePlanEmbed from './GamePlanEmbed'
import MyMistakesEmbed from './MyMistakesEmbed'
import MyPnlCalendarEmbed from './MyPnlCalendarEmbed'
import MyPnlStatsEmbed from './MyPnlStatsEmbed'
import MyPositionsRiskEmbed from './MyPositionsRiskEmbed'
import PlanVsActualEmbed from './PlanVsActualEmbed'
import PropFirmEmbed from './PropFirmEmbed'
import RevengeCleanEmbed from './RevengeCleanEmbed'
import RiskLeftTodayEmbed from './RiskLeftTodayEmbed'
import TickerCardEmbed from './TickerCardEmbed'
import TiltCheckEmbed from './TiltCheckEmbed'
import TradeRecapEmbed from './TradeRecapEmbed'

const html = document.documentElement
/** The member presses the eye while the page stands. */
const hide = (on = true) => act(async () => { applyPrivacy(html, on) })
const AMOUNT = /\$\d/
/** What is still written once the mask has taken what it marks: the words, the titles and the spoken labels. */
const readable = (container) => {
  const page = container.cloneNode(true)
  for (const n of page.querySelectorAll('[data-private]')) n.remove()
  return page.innerHTML
}

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => ({
  ok: true, status: 200, json: async () => ({ rows: [], more: 0, count: 0, live: false, note: null }),
}))))
afterEach(() => { applyPrivacy(html, false); vi.unstubAllGlobals() })

const asOf = '2026-10-20T14:05:00Z'
const MONTH = {
  asOf, source: 'manual', month: '2026-10', days: [{ day: '2026-10-02', pnl: 4567.89 }, { day: '2026-10-05', pnl: -2345.67 }],
  best: { day: '2026-10-02', pnl: 4567.89 }, worst: { day: '2026-10-05', pnl: -2345.67 },
}
// kind: [widget, what it was given, the member's own amounts, what stays]
const PLACED = {
  myPnlStats: [MyPnlStatsEmbed, {
    asOf, source: 'broker', range: { from: '2026-10-13', to: '2026-10-17' }, netPnl: 2840, winRate: 0.58, avgR: 0.6, tradeCount: 12,
    equity: [['2026-10-13', 100], ['2026-10-14', 900], ['2026-10-17', 2840]],
  }, ['+$2,840.00'], ['58%', '+0.6R']],
  myPnlCalendar: [MyPnlCalendarEmbed, MONTH, ['+$4,567.89', '-$2,345.67'], ['October 2026']],
  myPositionsRisk: [MyPositionsRiskEmbed, {
    asOf, source: 'broker', accountSize: 100000,
    rows: [{ positionId: 'p1', symbol: 'NVDA', side: 'long', sizePct: 8, openPnl: 610, stopPrice: 178, distToStopPct: 5, noStop: false }],
  }, ['+$610.00'], ['8.0%', '$178.00']],
  myMistakes: [MyMistakesEmbed, {
    asOf, source: 'manual', rows: [{ mistake: 'early_exit', cost30d: -1240.5, countNow: 5, countPrior: 3, trend: 'more' }],
  }, ['-$1,240.50'], ['Early exit']],
  tickerCard: [TickerCardEmbed, {
    asOf, source: 'mixed', symbol: 'NVDA', price: 187.4, changePct: 1.8, ma10: 181.2, ma50: 172.9, earningsDay: '2026-10-22', impliedMovePct: 7.1,
    history: { trades: 5, winRate: 0.6, netPnl: 1234.5 },
  }, ['+$1,234.50'], ['$187.40', '60%']],
  tradeRecap: [TradeRecapEmbed, {
    asOf, source: 'broker', tradeId: 'tr-1', symbol: 'NVDA', side: 'Long', entryDate: '2026-10-01', exitDate: '2026-10-14', entryPrice: 181.25,
    exitPrice: 196.5, r: 2.4, pnl: 7654.32, setup: 'VCP', holdDays: 13, mistakes: ['early_exit'],
    bars: [{ t: '2026-09-30', o: 179, h: 181, l: 178, c: 180 }, { t: '2026-10-01', o: 180, h: 183, l: 179, c: 182 }, { t: '2026-10-14', o: 195, h: 198, l: 194, c: 196.5 }],
  }, ['+$7,654.32'], ['$181.25', '$196.50', '+2.4R']],
}
const placed = (kind) => { const [Embed, payload] = PLACED[kind]; return <Embed attrs={widgetEmbedNode(kind, payload).attrs} /> }

describe('a widget in a note', () => {
  it.each(Object.keys(PLACED))('%s: what the member made is hidden, prices, percents and R stay', async (kind) => {
    const [, , own, stays] = PLACED[kind]
    const { container } = render(placed(kind))
    for (const text of [...own, ...stays]) expect(container.textContent, 'CONTROL: it says so with the mode off').toContain(text)
    await hide()
    for (const text of own) expect(readable(container)).not.toContain(text)
    for (const text of stays) expect(readable(container)).toContain(text)
  })

  it('the P&L line is blurred with its figure', () => {
    const { container } = render(placed('myPnlStats'))
    expect(container.querySelector('svg polyline').closest('[data-private-chart]')).not.toBeNull()
  })

  it('a day of the P&L calendar gives away neither its sum nor its sign', async () => {
    const { container } = render(placed('myPnlCalendar'))
    const day = (d) => container.querySelector(`li[data-day="${d}"]`)
    const marks = () => ['2026-10-02', '2026-10-05'].map((d) => day(d).querySelector('[aria-hidden="true"]').textContent)
    expect(marks()).toEqual(['2+', '5−'])
    await hide()
    expect(marks()).toEqual(['2', '5'])
    expect(day('2026-10-02').title).toBe(`Oct 2, 2026: ${PRIVACY_MASK}`)
    expect(day('2026-10-02')).toHaveAttribute('data-private-tone')      // its green goes with it (styles/tokens.css)
    const css = readFileSync(join(process.cwd(), 'src', 'pages', 'journal-2-0', 'components', 'notebook', 'widgets', 'SnapshotFrame.module.css'), 'utf8')
    const hidden = /:global\(:root\[data-privacy="on"\]\) \.heatCell\.up,\s*:global\(:root\[data-privacy="on"\]\) \.heatCell\.dn \{([^}]*)\}/.exec(css)
    expect(hidden?.[1], 'and the green or red of the day number itself').toMatch(/color:\s*var\(--set-text\)/)
    await hide(false)
    expect(marks()).toEqual(['2+', '5−'])
  })
})

const READY = { myTiltCheck: TiltCheckEmbed, myRevengeClean: RevengeCleanEmbed, myRiskLeftToday: RiskLeftTodayEmbed, myPropFirm: PropFirmEmbed, myGamePlan: GamePlanEmbed }
const WITH_AMOUNTS = Object.keys(FIX).filter((name) => Object.hasOwn(READY, FIX[name].kind) && AMOUNT.test(JSON.stringify(FIX[name].payload)))

describe('a ready-made widget: the server\'s own sentences', () => {
  it('CONTROL: four kinds have amounts in them', () => {
    expect(new Set(WITH_AMOUNTS.map((name) => FIX[name].kind))).toEqual(new Set(['myTiltCheck', 'myRiskLeftToday', 'myPropFirm', 'myGamePlan']))
  })
  it.each(WITH_AMOUNTS)('%s: every amount carries the mark, as sentences and as a table', (name) => {
    const { kind, payload } = FIX[name]
    const Embed = READY[kind]
    const { container } = render(<Embed attrs={{ widgetId: kind, params: payload }} />)
    expect(container.textContent).toMatch(AMOUNT)
    expect(readable(container)).not.toMatch(AMOUNT)
    if (screen.queryByRole('button', { name: CARD_MENU }) && queryRow('Show as table')) {
      pressRow('Show as table')
      expect(readable(container)).not.toMatch(AMOUNT)
    }
  })
  it('a plan beside its trade: the share counts are hidden, the prices stay', async () => {
    const { container } = render(<PlanVsActualEmbed attrs={{ widgetId: 'myPlanVsActual', params: FIX.pva_normal.payload }} />)
    expect(container.textContent).toContain('Size: planned 10 shares, entered 10.')
    await hide()
    expect(container.innerHTML).not.toMatch(/10 shares|entered 10/)
    expect(container.textContent).toContain(`Size: ${PRIVACY_MASK}`)
    expect(container.textContent).toContain('$96.00')
  })
})

const measure = (label, fmt) => ({ label, unit: 'trades', kind: fmt === 'pct' ? 'rate' : 'sum', fmt })
const row = (label, net, rate) => ({ label, label2: null, v1: net, n1: 20, s1: '', v2: rate, n2: 20, s2: '', n: 20, flagged: false })
const built = (view) => ({
  asOf, source: 'manual', sourceKey: 'closed_trades', title: 'Results by setup', defId: 'd-1', defRev: 1, def: { v: 1, source: 'closed_trades' },
  scopeLabel: 'Main account', rangeLabel: 'Last 90 days', count: 40, sourceDetail: 'Your closed trades in the Journal.', share: false, view,
  summary: 'Net P&L and Win rate by setup, over 40 trades.', measures: [measure('Net P&L', 'money'), measure('Win rate', 'pct')],
  value: { v1: 1300, n1: 40, s1: '', v2: 0.55, n2: 40, s2: '', n: 40 }, rows: [row('Flag', 1500, 0.6), row('VCP', -200, 0.5)],
})
const inNote = (view) => widgetEmbedNode('builtWidget', built(view)).attrs
const VIEWS = ['number', 'table', 'list', 'bar']
const blurred = (container) => container.querySelector('[data-private-chart]') !== null

describe('a widget the member built', () => {
  it.each(VIEWS)('%s, in a note: no amount in its words, titles or spoken labels; a drawing is blurred', async (view) => {
    const { container } = render(<BuiltWidgetEmbed attrs={inNote(view)} />)
    expect(container.innerHTML).toMatch(AMOUNT)
    expect(blurred(container)).toBe(false)
    await hide()
    expect(container.innerHTML).not.toMatch(AMOUNT)
    expect(container.innerHTML).toContain(PRIVACY_MASK)
    expect(container.innerHTML).toMatch(/\d\d\.0%/)
    expect(blurred(container)).toBe(view === 'bar')
  })

  it('shown as a table it can be read: its amounts are out of it, so nothing is blurred', async () => {
    await hide()
    const { container } = render(<BuiltWidgetEmbed attrs={inNote('bar')} />)
    pressRow('Show as table')
    expect(screen.getByTestId('built-table-alt').textContent).toContain(PRIVACY_MASK)
    expect(container.innerHTML).not.toMatch(AMOUNT)
    expect(blurred(container)).toBe(false)
  })

  it('a page its author published keeps its figures', async () => {
    await hide()
    const { container } = render(<BuiltWidgetEmbed attrs={inNote('bar')} shareView />)
    expect(container.innerHTML).toMatch(AMOUNT)
    expect(container.querySelector('[data-masked]')).toBeNull()
  })

  it('the trades behind a figure are asked for with the same question', async () => {
    const asked = []
    for (const on of [false, true]) {
      await hide(on)
      fetch.mockClear()
      const { container, unmount } = render(<BuiltWidgetEmbed attrs={inNote('bar')} />)
      const mark = container.querySelector('[data-built-cell]')
      act(() => mark.focus())
      fireEvent.keyDown(mark, { key: 'Enter' })
      await waitFor(() => expect(fetch).toHaveBeenCalled())
      asked.push(JSON.parse(fetch.mock.calls[0][1].body))
      await screen.findByRole('dialog')
      unmount()
    }
    expect(asked[0].cell).toEqual({ label: 'Flag' })
    expect(asked[1]).toEqual(asked[0])
  })

  it.each([...VIEWS.map((view) => [view, false]), ['bar', true]])('%s, in the builder\'s preview (on a phone: %s)', async (view, phone) => {
    const { container } = render(
      <PreviewPane payload={built(view)} name="Results" unit="trades" status="ok" error={null} phone={phone} onRetry={() => {}} onSuggestRange={() => {}} canSuggestRange={false} />,
    )
    expect(container.innerHTML).toMatch(AMOUNT)
    await hide()
    expect(container.innerHTML).not.toMatch(AMOUNT)
    if (phone) expect(screen.getByTestId('builder-summary-bar')).toHaveTextContent(`Results · 40 trades · ${PRIVACY_MASK}`)
    else expect(blurred(container)).toBe(view === 'bar')
  })

  it('its small picture on an example', async () => {
    const { container, unmount } = render(<MiniPreview payload={built('number')} />)
    expect(screen.getByText('+$1,300.00')).toHaveClass(mini.pos)
    await hide()
    expect(container.innerHTML).not.toMatch(AMOUNT)
    expect(screen.getByText(PRIVACY_MASK)).not.toHaveClass(mini.pos)
    unmount()
    expect(blurred(render(<MiniPreview payload={built('bar')} />).container)).toBe(true)
  })
})
