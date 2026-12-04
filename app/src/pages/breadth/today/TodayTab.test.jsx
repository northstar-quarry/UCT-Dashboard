/**
 * The Today tab: a slim header (The Read on one line, fed by fetches this tab
 * issues under the strip's own cache keys), the intraday breadth grid (six
 * panels by default, live-polled, a shared cursor), Signals today and Why
 * Health moved. Synthetic fixtures only.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('echarts-for-react', () => ({
  default: () => <div data-testid="echart" />,
}))

import TodayTab from './TodayTab'
import { analoguesKey, attributionKey } from '../views/breadthEndpoints'
import { PANELS_STORAGE_KEY, sessionOpenEpoch } from './intradayPanels'
import { RAIL_STORAGE_KEY } from './todayRail'
import { LAYOUTS_STORAGE_KEY } from './todayLayouts'

/** Minute samples from 9:30 ET on `date`. */
const sessionPts = (date, vals) => {
  const o = sessionOpenEpoch(date)
  return vals.map((v, i) => [o + i * 60, v])
}

const fmt0 = v => (v == null ? '—' : Number(v).toFixed(0))
const fmt1 = v => (v == null ? '—' : Number(v).toFixed(1))
const COLS = [
  { key: 'breadth_score', label: 'Health', fmt: fmt0 },
  { key: 'uct_exposure', label: 'UCT Exp', fmt: fmt0 },
  { key: 'up_4pct_today', label: 'Up 4%+', drillKey: 'up_4pct_today_list' },
  { key: 'down_4pct_today', label: 'Dn 4%+', drillKey: 'down_4pct_today_list' },
  { key: 'new_52w_highs', label: '52w NH' },
  { key: 'new_52w_lows', label: '52w NL' },
  { key: 'pct_above_20sma', label: '% >20SMA', fmt: fmt1 },
  { key: 'pct_above_50sma', label: '% >50SMA', fmt: fmt1 },
  { key: 'pct_above_200sma', label: '% >200SMA', fmt: fmt1 },
  { key: 'ratio_5day', label: '5D Ratio' },
  { key: 'ratio_10day', label: '10D Ratio' },
  { key: 'mcclellan_osc', label: 'McClellan', fmt: fmt1 },
]

// Synthetic history, newest-first.
const mkRow = (date, i, over = {}) => ({
  date, breadth_score: 50 + i, uct_exposure: 60 + i,
  up_4pct_today: 100 + i, down_4pct_today: 80 - i,
  new_52w_highs: 30 + i, new_52w_lows: 20 - i,
  pct_above_20sma: 40 + i, pct_above_50sma: 45 + i, pct_above_200sma: 50 + i,
  ratio_5day: 1.1, ratio_10day: 1.0, mcclellan_osc: 10,
  advancing: 300, declining: 200, is_ftd: false,
  ...over,
})
const DATES = ['2026-08-26', '2026-08-25', '2026-08-24', '2026-08-21', '2026-08-20']
const stored = DATES.map((d, i) => mkRow(d, DATES.length - i))
// Today: an FTD fires, and McClellan sits one tier short of overbought.
stored[0] = { ...stored[0], is_ftd: true, mcclellan_osc: 50 }

const attributionBody = {
  ok: true, date: '2026-08-26', total: 55,
  components: [
    { key: 'trend', label: 'Trend', present: true, points: 20, max_points: 30 },
    { key: 'thrust', label: 'Thrust', present: true, points: 8, max_points: 20 },
    { key: 'flat', label: 'Flat one', present: true, points: 5, max_points: 10 },
  ],
  prev: {
    date: '2026-08-25', total: 52,
    components: [
      { key: 'trend', label: 'Trend', present: true, points: 15, max_points: 30 },
      { key: 'thrust', label: 'Thrust', present: true, points: 10, max_points: 20 },
      { key: 'flat', label: 'Flat one', present: true, points: 5, max_points: 10 },
    ],
  },
}

function stubFetch({ attribution = attributionBody, sessionPath = null } = {}) {
  const fetchMock = vi.fn(url => {
    let body = { ok: false, path: {}, open: {} }
    if (url.includes('/score-components/')) body = attribution
    else if (url.includes('/analogues')) body = { analogues: [], reference_date: null }
    else if (url.includes('/session-path/') && sessionPath) body = sessionPath
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const fresh = ui => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>,
)
const finalFeed = { row: null, path: {}, openValues: {}, carried: new Set() }

// jsdom lays nothing out: give every box a size so the panels draw their SVG.
let sizeSpies = []
beforeEach(() => {
  localStorage.removeItem(PANELS_STORAGE_KEY)
  localStorage.removeItem(LAYOUTS_STORAGE_KEY)
  localStorage.removeItem(RAIL_STORAGE_KEY)
  sizeSpies = [
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600),
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(240),
  ]
})
afterEach(() => { vi.unstubAllGlobals(); sizeSpies.forEach(s => s.mockRestore()) })

describe('TodayTab — sections', () => {
  it('renders the slim header, The Read, six intraday panels and both cards — no tape', async () => {
    stubFetch({
      sessionPath: { ok: true, date: '2026-08-26', path: { pct_above_50sma: sessionPts('2026-08-26', [40, 45, 50]) }, open: {} },
    })
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    expect(screen.getByTestId('today-header')).toBeInTheDocument()
    expect(screen.getByTestId('the-read')).toBeInTheDocument()
    expect(screen.getByTestId('brief')).toBeInTheDocument()
    expect(screen.getByTestId('charts-meter')).toBeInTheDocument()
    expect(screen.queryByTestId('why-health-moved')).toBeNull()
    expect(screen.queryByTestId('tape-tiles')).toBeNull()
    const panels = await screen.findAllByTestId('intraday-panel')
    expect(panels.map(p => p.getAttribute('data-metric'))).toEqual([
      'pct_above_50sma', 'pct_above_20ema', 'adv_dec', 'breadth_score', 'up_down_4pct', 'highs_lows',
    ])
    // Calm cards: the header carries the tiles and no generated sentence; the cards draw the header's day.
    expect(screen.queryByTestId('intraday-session')).toBeNull()
    // Owner 2026-12-01: the Health and UCT Exposure tiles are gone; only the session tile stays.
    expect(screen.queryByTestId('tile-health')).toBeNull()
    expect(screen.queryByTestId('tile-exposure')).toBeNull()
    expect(screen.getByTestId('tile-session')).toBeInTheDocument()
    // (owner 2026-12-01) the phase chip and "The read" are ONE button now, named for the phase (else "Today")
    expect(screen.queryByTestId('today-phase')).toBeNull()
    expect(screen.getByTestId('the-read-more')).toBeInTheDocument()
    expect(screen.queryByTestId('today-brief')).toBeNull()
    expect(screen.queryByText('UCT Exposure')).toBeNull()
  })

  it('a panel reads day range · prior close (the prior STORED row) · now, and draws its line', async () => {
    const fetchMock = stubFetch({
      sessionPath: { ok: true, date: '2026-08-26', path: { pct_above_50sma: sessionPts('2026-08-26', [40, 38.1, 42.7, 41]) }, open: {} },
    })
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    const panel = (await screen.findAllByTestId('intraday-panel'))[0]
    // stored[1] (Aug 25) closed % above 50-day at 49 — labeled quietly at the prior-close line.
    // (owner 2026-12-02) the prior close is quiet text in the axis column at its dotted line
    await waitFor(() => expect(within(panel).getByTestId('panel-prior-label')).toHaveTextContent('Prior close 49.0%49.0%'))
    // (owner 2026-12-02) the CURRENT value is the filled chip on the axis, in the line's color
    expect(within(panel).getByTestId('panel-now-chip')).toHaveTextContent('41.0%')
    expect(within(panel).getByTestId('panel-range')).toHaveTextContent('Day 38.1% – 42.7%')
    expect(within(panel).getByTestId('panel-now')).toHaveTextContent('41.0%')
    // (owner 2026-12-02) the change reads as an arrow and a size, with what it is measured against
    expect(within(panel).getByTestId('panel-change')).toHaveTextContent(/^▼8.0$/)
    expect(within(panel).getByTestId('panel-change')).toHaveAttribute('data-tone', 'loss')
    // the default single line is split at the prior close (fill + stroke), not one color
    expect(within(panel).getByTestId('panel-area')).toHaveAttribute('data-split')
    expect(within(panel).getByTestId('panel-line')).toHaveAttribute('data-split')
    expect(within(panel).getByTestId('panel-prior')).toBeInTheDocument()
    // no value tag by default: the big header value replaces it
    // A point a minute: the route is asked for up to 400.
    expect(fetchMock.mock.calls.map(c => c[0])).toContain('/api/breadth-monitor/session-path/2026-08-26?limit=400')
  })

  it('the cursor shows only on the panel under the mouse, reading its raw sample', async () => {
    stubFetch({
      sessionPath: {
        ok: true, date: '2026-08-26',
        path: {
          pct_above_50sma: sessionPts('2026-08-26', [40, 41, 42, 43]),
          advancing: sessionPts('2026-08-26', [0, 150, 300, 220]),
          declining: sessionPts('2026-08-26', [100, 100, 100, 100]),
        },
        open: {},
      },
    })
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    const panels = await screen.findAllByTestId('intraday-panel')
    await within(panels[0]).findByTestId('panel-line')
    fireEvent.pointerMove(within(panels[0]).getByTestId('panel-plot'), { clientX: 0 })
    expect(within(panels[0]).getByTestId('panel-cursor')).toBeInTheDocument()
    expect(within(panels[0]).getByTestId('panel-now')).toHaveTextContent('40.0%')
    expect(within(panels[2]).queryByTestId('panel-cursor')).toBeNull()
    expect(within(panels[2]).getByTestId('panel-zero')).toBeInTheDocument()
    // the rail (owner 2026-12-02) reads the same minute: its header names it, the 50-day row reads 40.0%
    const meter = screen.getByTestId('charts-meter')
    expect(within(meter).getByTestId('charts-meter-meta')).toHaveTextContent(/^At 9:3\d$/)
    expect(within(meter).getByTestId('meter-pct_above_50sma')).toHaveTextContent('40.0%')
    fireEvent.pointerLeave(within(panels[0]).getByTestId('panel-plot'))
    expect(within(panels[0]).queryByTestId('panel-cursor')).toBeNull()
    expect(within(meter).getByTestId('charts-meter-meta')).not.toHaveTextContent(/^At /)
    expect(within(meter).getByTestId('meter-pct_above_50sma')).toHaveTextContent('43.0%')
  })

  it('the scoreboard: custom rows untied from the charts, edited, charted, and sorted by the biggest move', async () => {
    stubFetch({
      sessionPath: {
        ok: true, date: '2026-08-26', open: {},
        path: {
          pct_above_50sma: sessionPts('2026-08-26', [48, 50, 52]),
          up_4pct_today: sessionPts('2026-08-26', [20, 19, 18]),
          down_4pct_today: sessionPts('2026-08-26', [50, 55, 61]),
          pct_above_200sma: sessionPts('2026-08-26', [55, 54, 53]),
        },
      },
    })
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    const card = screen.getByTestId('charts-meter')
    const rowIds = () => within(card).queryAllByRole('listitem').map(li => li.getAttribute('data-testid'))
    const menu = () => fireEvent.click(within(card).getByRole('button', { name: "Today's moves settings" }))
    expect(card).toHaveAttribute('data-mode', 'linked')

    // Custom: the list starts as the charts' measures, under its own title
    menu()
    fireEvent.click(screen.getByRole('option', { name: /^Custom/ }))
    expect(card).toHaveAttribute('data-mode', 'custom')
    expect(within(card).getByTestId('charts-meter-mode')).toHaveTextContent('Custom')
    expect(rowIds()).toEqual([
      'meter-pct_above_50sma', 'meter-pct_above_20ema', 'meter-adv_dec', 'meter-breadth_score', 'meter-up_down_4pct', 'meter-highs_lows',
    ])

    // …and no longer follows a chart swap
    const panel = (await screen.findAllByTestId('intraday-panel'))[1]
    fireEvent.click(within(panel).getByRole('button', { name: /Panel metric/ }))
    fireEvent.click(screen.getByRole('option', { name: '% above 200-day' }))
    expect(rowIds()[1]).toBe('meter-pct_above_20ema')

    // Edit rows: remove one, add one, a universe per row
    menu()
    fireEvent.click(screen.getByRole('option', { name: 'Edit rows' }))
    fireEvent.click(within(within(card).getByTestId('meter-pct_above_20ema')).getByTestId('rail-remove'))
    fireEvent.click(within(card).getByTestId('rail-add'))
    fireEvent.click(screen.getByRole('option', { name: '% above 200-day' }))
    expect(rowIds()).toEqual([
      'meter-pct_above_50sma', 'meter-adv_dec', 'meter-breadth_score', 'meter-up_down_4pct', 'meter-highs_lows', 'meter-pct_above_200sma',
    ])
    fireEvent.click(within(within(card).getByTestId('meter-adv_dec')).getByRole('button', { name: /Universe/ }))
    fireEvent.click(screen.getByRole('option', { name: 'Nasdaq' }))
    fireEvent.click(within(card).getByTestId('rail-done'))
    expect(within(card).queryByTestId('rail-add')).toBeNull()
    expect(JSON.parse(localStorage.getItem(RAIL_STORAGE_KEY)).Default.items[1]).toEqual({ id: 'adv_dec', universe: 'nasdaq' })

    // Chart this: the row's measure replaces chart 1
    fireEvent.click(within(within(card).getByTestId('meter-up_down_4pct')).getByRole('button', { name: /chart this/ }))
    fireEvent.click(screen.getByRole('option', { name: /^Chart 1:/ }))
    expect(screen.getAllByTestId('intraday-panel')[0]).toHaveAttribute('data-metric', 'up_down_4pct')

    // Biggest move first: rows without a reading go last
    menu()
    fireEvent.click(screen.getByRole('option', { name: /^Biggest move/ }))
    await waitFor(() => expect(rowIds()[0]).not.toBe('meter-pct_above_50sma'))
    expect(JSON.parse(localStorage.getItem(RAIL_STORAGE_KEY)).Default.sort).toBe('move')

    // back to linked: the charts' rows again
    menu()
    fireEvent.click(screen.getByRole('option', { name: /^Linked to charts/ }))
    expect(within(card).queryByTestId('charts-meter-mode')).toBeNull()
    expect(within(card).getByText("Today's moves")).toBeInTheDocument()
  })

  it("Today's moves and the brief share one rail beside the cards", async () => {
    stubFetch({})
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    const rail = await screen.findByTestId('today-rail')
    expect(within(rail).getByTestId('charts-meter')).toBeInTheDocument()
    expect(within(rail).getByTestId('brief')).toBeInTheDocument()
    // the meter comes first, Signals under it
    // (owner 2026-12-02) for now: Today's moves, then the brief, and nothing else
    expect(within(rail).getByTestId('charts-meter').compareDocumentPosition(within(rail).getByTestId('brief')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(rail).queryByTestId('signals-today')).toBeNull()
  })

  it('a panel\'s metric can be swapped, panels removed and added — persisted on the device', async () => {
    stubFetch({
      sessionPath: { ok: true, date: '2026-08-26', path: { pct_above_50sma: sessionPts('2026-08-26', [40, 45]) }, open: {} },
    })
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    let panels = await screen.findAllByTestId('intraday-panel')
    fireEvent.click(within(panels[1]).getByRole('button', { name: /Panel metric/ }))
    fireEvent.click(screen.getByRole('option', { name: '% above 200-day' }))
    expect(JSON.parse(localStorage.getItem(PANELS_STORAGE_KEY))[1]).toEqual({ id: 'pct_above_200sma' })

    // (owner 2026-12-01) one click: the × beside ⋯ removes the card
    fireEvent.click(within(panels[5]).getByTestId('panel-remove'))
    panels = screen.getAllByTestId('intraday-panel')
    expect(panels).toHaveLength(5)
    expect(screen.queryByTestId('today-undo')).toBeNull()
    // …and "Remove chart" in the ⋯ menu does the same
    fireEvent.click(within(panels[4]).getByRole('button', { name: /chart settings/ }))
    fireEvent.click(within(within(panels[4]).getByTestId('panel-settings')).getByRole('button', { name: /^Remove .* chart$/ }))
    expect(screen.getAllByTestId('intraday-panel')).toHaveLength(4)

    fireEvent.click(screen.getByRole('button', { name: '+ Add chart' }))
    fireEvent.click(screen.getByRole('option', { name: 'Advancers vs decliners' }))
    expect(screen.getAllByTestId('intraday-panel')).toHaveLength(5)
    expect(JSON.parse(localStorage.getItem(PANELS_STORAGE_KEY)).map(p => p.id)).toEqual([
      'pct_above_50sma', 'pct_above_200sma', 'adv_dec', 'breadth_score', 'adv_dec',
    ])
    // the Layout menu's Revert (UCT Core, edited) replaces "Reset to default"
    fireEvent.click(screen.getByTestId('today-layout'))
    fireEvent.click(screen.getByRole('button', { name: 'Revert' }))
    expect(screen.getAllByTestId('intraday-panel')[1]).toHaveAttribute('data-metric', 'pct_above_20ema')
  })

  it('issues The Read\'s two fetches under the strip\'s own cache keys', async () => {
    const fetchMock = stubFetch()
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    await waitFor(() => expect(fetchMock.mock.calls.map(c => c[0])).toContain(attributionKey('2026-08-26', stored.length)))
    const urls = fetchMock.mock.calls.map(c => c[0])
    expect(urls).toContain(analoguesKey(5))
    expect(urls).toContain(attributionKey('2026-08-26', stored.length))
    // …and the brief opens off those same cache entries, with its fixed row order
    fireEvent.click(await screen.findByTestId('the-read-more'))
    const brief = await screen.findByTestId('today-brief')
    const order = within(brief).queryAllByTestId(/^brief-(divergence|rotation|analogues|percentile|events)$/).map(n => n.dataset.testid)
    const want = ['brief-divergence', 'brief-rotation', 'brief-analogues', 'brief-percentile', 'brief-events']
    expect(order).toEqual(want.filter(k => order.includes(k)))
    // no jargon lines
    expect(brief).not.toHaveTextContent(/on the ladder|Signal of the day|Notable:/)
  })

  it('"Your charts vs prior close": a meter row per card, in the grid\'s order, following a swap', async () => {
    stubFetch({
      sessionPath: {
        ok: true, date: '2026-08-26', open: {},
        path: {
          pct_above_50sma: sessionPts('2026-08-26', [48, 50, 52]),
          up_4pct_today: sessionPts('2026-08-26', [20, 19, 18]),
          down_4pct_today: sessionPts('2026-08-26', [50, 55, 61]),
          pct_above_200sma: sessionPts('2026-08-26', [55, 54, 53]),
        },
      },
    })
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    const card = screen.getByTestId('charts-meter')
    // (owner 2026-12-02) no "As of the close" — quiet when the market is closed
    expect(within(card).queryByText('As of the close')).toBeNull()
    const rowIds = () => within(card).getAllByRole('listitem').map(li => li.getAttribute('data-testid'))
    expect(rowIds()).toEqual([
      'meter-pct_above_50sma', 'meter-pct_above_20ema', 'meter-adv_dec',
      'meter-breadth_score', 'meter-up_down_4pct', 'meter-highs_lows',
    ])
    // % above 50-day: 52.0% now vs the prior stored close 49 → +3.0, a gain bar
    const p50 = await within(card).findByTestId('meter-pct_above_50sma')
    await waitFor(() => expect(p50).toHaveTextContent('52.0%'))
    expect(p50).toHaveTextContent('+3.0')
    // the pair reads its net
    expect(within(card).getByTestId('meter-up_down_4pct')).toHaveTextContent('−43')
    expect(within(card).getByTestId('meter-up_down_4pct')).not.toHaveTextContent(/net/)

    // swap card 2 to % above 200-day: its meter row follows at once
    const panel = screen.getAllByTestId('intraday-panel')[1]
    fireEvent.click(within(panel).getByRole('button', { name: /Panel metric/ }))
    fireEvent.click(screen.getByRole('option', { name: '% above 200-day' }))
    expect(rowIds()[1]).toBe('meter-pct_above_200sma')
    await waitFor(() => expect(within(card).getByTestId('meter-pct_above_200sma')).toHaveTextContent('53.0%'))

    // hovering a row marks its card
    fireEvent.pointerEnter(within(card).getByTestId('meter-pct_above_200sma'))
    expect(screen.getAllByTestId('intraday-panel')[1]).toHaveAttribute('data-highlight')
  })

})

describe('TodayTab — per-panel settings', () => {
  it('layouts: an edited UCT Core saves as the member\'s own, which autosaves; switching back shows UCT Core', async () => {
    stubFetch({
      sessionPath: { ok: true, date: '2026-08-26', path: { pct_above_50sma: sessionPts('2026-08-26', [40, 45]) }, open: {} },
    })
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    let panels = await screen.findAllByTestId('intraday-panel')
    expect(screen.getByTestId('today-layout')).toHaveTextContent('LayoutUCT Core')
    fireEvent.click(within(panels[5]).getByTestId('panel-remove'))
    expect(screen.getByTestId('today-layout')).toHaveTextContent('UCT Core· edited')
    fireEvent.click(screen.getByTestId('today-layout'))
    fireEvent.click(screen.getByRole('button', { name: '+ Save as new…' }))
    fireEvent.change(screen.getByLabelText('New layout name'), { target: { value: 'Five charts' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByTestId('today-layout')).toHaveTextContent('LayoutFive charts')
    // own layouts autosave
    panels = screen.getAllByTestId('intraday-panel')
    fireEvent.click(within(panels[4]).getByTestId('panel-remove'))
    expect(JSON.parse(localStorage.getItem(LAYOUTS_STORAGE_KEY)).layouts['Five charts']).toHaveLength(4)
    // back to UCT Core: the six defaults; and to Five charts again: its four
    fireEvent.click(screen.getByTestId('layout-Default'))
    expect(screen.getAllByTestId('intraday-panel')).toHaveLength(6)
    fireEvent.click(screen.getByTestId('layout-Five charts'))
    expect(screen.getAllByTestId('intraday-panel')).toHaveLength(4)
  })

  it('the ⋯ menu sets a title, a line color and what the chart draws — persisted, and reset', async () => {
    stubFetch({
      sessionPath: { ok: true, date: '2026-08-26', path: { pct_above_50sma: sessionPts('2026-08-26', [40, 41, 40, 42]) }, open: {} },
    })
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    const panel = (await screen.findAllByTestId('intraday-panel'))[0]
    await within(panel).findByTestId('panel-line')
    fireEvent.click(within(panel).getByRole('button', { name: /chart settings/ }))
    const menu = within(panel).getByTestId('panel-settings')
    fireEvent.change(within(menu).getByLabelText('Title'), { target: { value: 'Trend' } })
    // (owner 2026-12-02) a card's own up and down colors; each chip opens the chart section's full ColorPanel
    fireEvent.click(within(menu).getByRole('button', { name: 'Above the prior close color' }))
    const colorPanel = screen.getByRole('dialog', { name: /% above 50-day · above the prior close/ })
    fireEvent.click(within(colorPanel).getByTitle('#3f7fe0'))   // the palette's blue anchor
    // no "Value tag" any more: the axis chip shows the current value on every card
    expect(within(menu).queryByRole('menuitemcheckbox', { name: 'Value tag' })).toBeNull()
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: 'Day high / low marks' }))
    expect(within(panel).getByTestId('panel-title')).toHaveTextContent('Trend')
    expect(within(panel).getByTestId('panel-hilo')).toBeInTheDocument()
    // still split above / below the prior close — the card's own "up" is the chosen blue (its --br-up)
    expect(within(panel).getByTestId('panel-line')).toHaveAttribute('data-split')
    expect(panel.style.getPropertyValue('--br-up')).toBe('#3f7fe0')
    expect(panel.style.getPropertyValue('--br-down')).toBe('')
    const saved = JSON.parse(localStorage.getItem(PANELS_STORAGE_KEY))[0]
    expect(saved).toMatchObject({ id: 'pct_above_50sma', title: 'Trend', opts: { hilo: true } })
    expect(saved.colors).toEqual({ __up: '#3f7fe0' })
    fireEvent.click(within(menu).getByRole('button', { name: 'Use default' }))
    expect(panel.style.getPropertyValue('--br-up')).toBe('')

    // a pair's net card (Advancers vs decliners) has the same two colors
    const net = screen.getAllByTestId('intraday-panel')[2]
    fireEvent.click(within(net).getByRole('button', { name: /chart settings/ }))
    const netMenu = within(net).getByTestId('panel-settings')
    expect(within(netMenu).getByRole('button', { name: 'Above the prior close color' })).toBeInTheDocument()
    expect(within(netMenu).getByRole('button', { name: 'Below the prior close color' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })

    // the Layout menu's Revert (UCT Core, edited) replaces "Reset to default"
    fireEvent.click(screen.getByTestId('today-layout'))
    fireEvent.click(screen.getByRole('button', { name: 'Revert' }))
    const again = screen.getAllByTestId('intraday-panel')[0]
    expect(within(again).queryByTestId('panel-title')).toBeNull()
    expect(within(again).getByTestId('panel-line')).toHaveAttribute('data-split')
    expect(again.style.getPropertyValue('--br-up')).toBe('')
  })
})

describe('TodayTab — paired cards', () => {
  it('a paired card draws its NET line (up − down) like every other card; "Both lines" brings the two back', async () => {
    stubFetch({
      sessionPath: {
        ok: true, date: '2026-08-26', open: {},
        path: {
          up_4pct_today: sessionPts('2026-08-26', [20, 19, 18]),
          down_4pct_today: sessionPts('2026-08-26', [50, 55, 61]),
        },
      },
    })
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    const panel = (await screen.findAllByTestId('intraday-panel'))[4]
    await within(panel).findAllByTestId('panel-line')
    // (owner 2026-12-01) one split line: the net, with both raw readings in words beside it
    expect(within(panel).getAllByTestId('panel-line')).toHaveLength(1)
    expect(within(panel).getByTestId('panel-line')).toHaveAttribute('data-split')
    expect(within(panel).getByTestId('panel-now')).toHaveTextContent(/^−43$/)
    expect(within(panel).getByTestId('panel-pair')).toHaveTextContent('18 up 4% · 61 down 4%')
    expect(within(panel).queryByTestId('panel-legend')).toBeNull()
    // both raw lines on request: the header reads the same (the net top-right, the counts under the name), plus a legend
    fireEvent.click(within(panel).getByRole('button', { name: /chart settings/ }))
    fireEvent.click(within(panel).getByRole('menuitemcheckbox', { name: 'Both lines, not the net' }))
    expect(within(panel).getAllByTestId('panel-line')).toHaveLength(2)
    expect(within(panel).getByTestId('panel-now')).toHaveTextContent(/^−43$/)
    expect(within(panel).getByTestId('panel-pair')).toHaveTextContent('18 up 4% · 61 down 4%')
    const legend = within(panel).getByTestId('panel-legend')
    expect(legend).toHaveTextContent('Up 4%18')
    expect(legend).toHaveTextContent('Down 4%61')
    // no fill and no prior-close line on a paired card
    expect(within(panel).queryByTestId('panel-area')).toBeNull()
    expect(within(panel).queryByTestId('panel-prior')).toBeNull()
  })
})

describe('TodayTab — universes', () => {
  it('a panel switched to Nasdaq reads the Nasdaq feed and its prior close; UCT-only metrics are disabled there', async () => {
    const fetchMock = vi.fn(url => {
      let body = { ok: false, path: {}, open: {} }
      if (url.includes('/score-components/')) body = attributionBody
      else if (url.includes('/analogues')) body = { analogues: [], reference_date: null }
      else if (url.includes('/session-path/') && url.includes('universe=nasdaq')) {
        body = {
          ok: true, date: '2026-08-26', universe: 'nasdaq', open: {}, prior: { advancing: 100, declining: 400 },
          path: { advancing: sessionPts('2026-08-26', [100, 200, 380]), declining: sessionPts('2026-08-26', [350, 300, 300]) },
        }
      } else if (url.includes('/session-path/')) {
        body = { ok: true, date: '2026-08-26', open: {}, path: { advancing: sessionPts('2026-08-26', [100, 200, 300]), declining: sessionPts('2026-08-26', [90, 180, 270]) } }
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
    })
    vi.stubGlobal('fetch', fetchMock)
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    const panel = (await screen.findAllByTestId('intraday-panel'))[2]
    await within(panel).findByTestId('panel-line')
    expect(within(panel).getByTestId('panel-now')).toHaveTextContent('+30')
    // no universe request until a panel uses one
    expect(fetchMock.mock.calls.some(c => c[0].includes('universe='))).toBe(false)

    fireEvent.click(within(panel).getByRole('button', { name: /Universe/ }))
    fireEvent.click(screen.getByRole('option', { name: 'Nasdaq' }))
    await waitFor(() => expect(within(panel).getByTestId('panel-now')).toHaveTextContent('+80'))
    expect(within(panel).getByTestId('panel-prior-label')).toHaveTextContent('−300')
    expect(fetchMock.mock.calls.filter(c => c[0].includes('universe=nasdaq'))).not.toHaveLength(0)
    expect(JSON.parse(localStorage.getItem(PANELS_STORAGE_KEY))[2]).toEqual({ id: 'adv_dec', universe: 'nasdaq' })

    // Health is UCT only: listed, disabled, hinted — and the menu has its sections
    fireEvent.click(within(panel).getByRole('button', { name: /Panel metric/ }))
    const health = screen.getByRole('option', { name: /Health/ })
    expect(health).toBeDisabled()
    expect(health).toHaveTextContent('UCT only')
    expect(screen.getByRole('group', { name: 'Momentum' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })

    // Health's own panel cannot pick another universe
    const healthPanel = screen.getAllByTestId('intraday-panel')[3]
    fireEvent.click(within(healthPanel).getByRole('button', { name: /Universe/ }))
    expect(screen.getByRole('option', { name: 'NYSE' })).toBeDisabled()
  })

  it('a universe with no samples yet says so quietly', async () => {
    vi.stubGlobal('fetch', vi.fn(url => {
      let body = { ok: false, path: {}, open: {} }
      if (url.includes('/score-components/')) body = attributionBody
      else if (url.includes('/session-path/') && !url.includes('universe=')) {
        body = { ok: true, date: '2026-08-26', open: {}, path: { advancing: sessionPts('2026-08-26', [10, 20]), declining: sessionPts('2026-08-26', [5, 5]) } }
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
    }))
    localStorage.setItem(PANELS_STORAGE_KEY, JSON.stringify([{ id: 'adv_decline', universe: 'nyse' }]))
    fresh(<TodayTab rows={stored} live={finalFeed} cols={COLS} />)
    expect(await screen.findByText('No NYSE samples recorded for this session')).toBeInTheDocument()
  })
})

describe('TodayTab — live and closed market', () => {
  it('closed market: the last session reads FINAL, and nothing is blank', async () => {
    stubFetch()
    fresh(<TodayTab rows={stored} live={{ row: null, path: {} }} cols={COLS} />)
    expect(screen.getByTestId('today-state')).toHaveTextContent('Final')
    // No stored path for the day (nor the day before) → the grid says so, never a blank.
    expect(await screen.findByText(/No intraday session recorded yet/)).toBeInTheDocument()
  })

  it('live: LIVE badge, live cards, and the meter card says it is live', async () => {
    const fetchMock = stubFetch({ attribution: { ...attributionBody, date: '2026-08-26' } })
    const liveRow = { ...mkRow('2026-08-27', 9), _live: true }
    const live = {
      row: liveRow, clock: '1:42 PM', marketOpen: true,
      path: { pct_above_50sma: sessionPts('2026-08-27', [50, 52, 54]) }, openValues: { pct_above_50sma: 50 },
      carried: new Set(), accuracy: {}, partial: new Set(),
    }
    fresh(<TodayTab rows={[liveRow, ...stored]} live={live} cols={COLS} />)
    // (owner 2026-12-01) state, day and clock are one item
    expect(screen.getByTestId('today-state')).toHaveTextContent(/^Live · Thu Aug 27 · 1:42 PM ET$/)
    // The store read failed for the live day → the live payload's own path stands in.
    expect((await screen.findAllByTestId('panel-line')).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('intraday-session')).toBeNull()
    expect(screen.getByTestId('tile-session')).toHaveAttribute('data-state', 'live')
    // the meter card says it is live
    expect(within(screen.getByTestId('charts-meter')).getByText('Live · 1:42 PM')).toBeInTheDocument()
    // Score components are only asked of a STORED session.
    expect(fetchMock.mock.calls.map(c => c[0]).some(u => u.includes('/score-components/2026-08-27'))).toBe(false)
  })

  it('no rows while loading shows the skeleton, not an empty day', () => {
    stubFetch()
    fresh(<TodayTab rows={[]} live={finalFeed} cols={COLS} loading />)
    expect(screen.getByTestId('today-loading')).toBeInTheDocument()
  })

})
