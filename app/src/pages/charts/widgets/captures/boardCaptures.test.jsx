// EVERY CHARTS WIDGET HAS A COPY IN A NOTE (owner 2026-12-23: "essentially all of them").
//
// The types are read from the board's own table (WidgetHost WORKSPACE_WIDGETS), none is typed: a widget added to /charts
// fails here until a note can hold it. For the seven added that day: the `/` insert freezes the SAME node the widget's own
// Send to Journal sends, and the note draws that node with no request for data.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { WorkspaceContext } from '../../WorkspaceContext'
import { frozenWorkspaceValue } from '../../../journal-2-0/components/notebook/frozenWorkspace'
import { CAPTURE_KINDS, widgetEmbedNode } from '../../../journal-2-0/lib/notebookWidgets'
import { isReconstructable, paramsPlainText } from '../../../../widgets/registry'
import * as lists from '../../../journal-2-0/components/notebook/boardLists'
import * as plots from '../../../journal-2-0/components/notebook/boardPlots'
import { thinSeries, pulseStats } from './nhnlPulseCapture'
import { spreadOut } from './scatterCapture'
import { canvasInk } from '../canvasInk'
import NewHighsLowsWidget from '../NewHighsLowsWidget'
import NhnlPulseWidget from '../NhnlPulseWidget'
import VolumeScanWidget from '../VolumeScanWidget'
import ScatterWidget from '../ScatterWidget'
import ProfileWidget from '../ProfileWidget'
import OptionsFlowWidget from '../OptionsFlowWidget'
import PeriodSortWidget from '../PeriodSortWidget'
import { WidgetDoorContext, mountedWidgetDoor } from '../../widgetDoors'
import { sendCaptureToJournal } from '../../../journal-2-0/lib/sendToJournal'

const drawn = vi.hoisted(() => [])
vi.mock('echarts-for-react', () => ({ default: ({ option }) => { drawn.push(option); return <div data-testid="plot" /> } }))
vi.mock('../../../Watchlists', () => ({ default: ({ scanFooter }) => <div>{scanFooter}</div> }))
vi.mock('../../../../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../../../../utils/barsWarm', () => ({ prewarmVisibleList: () => {}, prefetchListDeep: () => {} }))
const sent = vi.hoisted(() => [])
vi.mock('../../../journal-2-0/lib/captureTargets', async (orig) => ({
  ...(await orig()), CAPTURE_TARGETS: { note: { run: async (attrs) => { sent.push(attrs); return 'Saved' } } },
}))

const NOW = Date.UTC(2026, 11, 23, 18, 26)   // 1:26 PM ET
const ASOF = '2026-12-23T18:25:58+00:00'
const API = {
  '/api/nhnl/live': { window: 'rth', asof: ASOF, highs_total: 214, lows_total: 31, highs: [{ sym: 'NVDA', count: 12, price: 1 }], lows: [{ sym: 'INTC', count: 3 }] },
  '/api/nhnl/series': { window: 'rth', asof: ASOF, series: [0, 1, 2, 3].map((i) => ({ t: new Date(NOW - (4 - i) * 5000).toISOString(), hi: 2 + i, lo: 1 })) },
  '/api/volume-scan/live': { window: 'rth', asof: ASOF, rows: [{ sym: 'LOWT', tier: 1, rvol: 2, lit: true, price: 10, move: 0.3, pct: 1 }, { sym: 'TOPT', tier: 5, rvol: 9, lit: true, price: 20, move: 2, pct: 8 }] },
  '/api/scatter/metrics': { metrics: [{ key: 'rvol', label: 'Relative volume', unit: 'x', group: 'V' }, { key: 'chg_today', label: 'Change today', unit: 'pct', group: 'P' }] },
  '/api/scatter/universes': { groups: [] },
  '/api/scatter/data': { rth: true, cumfrac: 1, tickers: [{ sym: 'AMD', dir: 'up', m: { rvol: 2.5, chg_today: 3.1 } }, { sym: 'BA', dir: 'down', m: { rvol: 0.7, chg_today: -1.2 } }] },
  '/api/scatter/live': { points: {}, cumfrac: 1 },
  '/api/stock-brief/NVDA': { status: 'ready', company: 'Fixture Chips', stats: { ytd_gain_pct: 41.5, range_dir: 'up', range_pct: 80, avg_dollar_vol: 2e10 }, earnings: [{ year: 2026, quarter: 3, eps_actual: 1.3, eps_surprise_pct: 5, revenue_actual: 5e10, revenue_surprise_pct: 2 }], profile: { company_desc: 'Makes fixture chips.', run_story: null } },
  '/api/fundamentals/NVDA': { market_cap: '$4.1T', ceo: 'A Person', secret: 'x' },
  '/api/groups/peers': { peers: ['NVDA', 'AMD'] },
  '/api/live/massive/recent': { alerts: [{ id: 7, ticker: 'TSLA', cp: 'C', strike: 400, exp: '1/16/27', dte: 24, alertPremium: 1250000, _type: 'sweep', _direction: 'bull', timestamp: NOW / 1000 }] },
  '/api/scans/period-change': { status: 'ready', as_of: ASOF, start: 20261201, end: 20261223, results: [{ sym: 'SLOW', period_change: 4 }, { sym: 'FAST', period_change: 88.5, industry: 'Semiconductors' }] },
  '/api/auth/preferences': {},
}
const asked = []
const answer = async (url) => {
  const key = String(url).split('?')[0]
  asked.push(key)
  const body = API[key]
  return { ok: body !== undefined, status: body === undefined ? 404 : 200, json: async () => body, text: async () => JSON.stringify(body) }
}
const host = (node, symbol = null) => render(
  <MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <WorkspaceContext.Provider value={frozenWorkspaceValue({ symbol })}>{node}</WorkspaceContext.Provider>
  </SWRConfig></MemoryRouter>)

const realFetch = globalThis.fetch
beforeEach(() => {
  sent.length = 0; asked.length = 0; drawn.length = 0
  globalThis.fetch = vi.fn(answer)
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW))
})
afterEach(() => { cleanup(); vi.useRealTimers(); globalThis.fetch = realFetch })

const src = (f) => fs.readFileSync(path.join(process.cwd(), 'src', f), 'utf8').replace(/\r\n/g, '\n')
describe('every Charts widget can live in a note', () => {
  const file = src('pages/charts/WidgetHost.jsx')
  const at = file.indexOf('export const WORKSPACE_WIDGETS')
  const types = [...file.slice(at, file.indexOf('\n}\n', at)).matchAll(/^ {2}(\w+): \{/gm)].map((m) => m[1])
  const view = src('pages/journal-2-0/components/notebook/WidgetEmbedView.jsx')
  // Not a capture: the Notebook itself, and Trade Exchange's licensed feed, which goes in one headline at a time.
  // (2026-12-28) My Indicators is not one YET: its rows are the member's own indicators on the newest close, and a
  // frozen copy needs a server builder for those cells that does not exist (registry: `reconstructable: false`).
  const NOT = { notebook: 'the notebook inside a note', tradeExchangeNews: 'tradeExchangeHeadline', researchLibrary: 'tradeExchangeHeadline',
    portfolio: 'the member’s own money, live: never frozen into a note',
    indicators: 'no frozen copy of the member’s indicator cells yet' }
  it('CONTROL: the board was read', () => { expect(types).toEqual(expect.arrayContaining(['chart', 'nhnl', 'periodsort'])) })
  it.each(types.filter((t) => !NOT[t]))('%s', (t) => {
    expect(new RegExp(`\\n {2}${t}: lazyLeaf|'${t}'[,\\]]`).test(view), `${t} has no renderer in WidgetEmbedView`).toBe(true)
    if (t !== 'chart' && t !== 'aisearch') expect(CAPTURE_KINDS.map((k) => k.id), `${t} has no / insert`).toContain(t)
  })
})

const CASES = [
  ['nhnl', NewHighsLowsWidget, {}, ['NVDA', '214', 'INTC', 'UCT Universe', 'Dec 23, 1:25 PM ET']],
  ['nhnlPulse', NhnlPulseWidget, {}, ['H/L Pulse', '3.5', 'peak 5 / 1', 'Dec 23, 1:25 PM ET']],
  ['volumescan', VolumeScanWidget, {}, ['TOPT', 'Extreme', 'Top 1,000', 'Dec 23, 1:25 PM ET']],
  ['scatter', ScatterWidget, {}, ['S&P 500', 'Relative volume', 'Change today', '2 stocks', 'Dec 23, 1:26 PM ET']],
  ['profile', ProfileWidget, { symbol: 'NVDA' }, ['Makes fixture chips.', '$4.1T', 'Q3 2026', 'AMD', '2026 Gain', 'Dec 23, 1:26 PM ET']],
  ['optionsflow', OptionsFlowWidget, {}, ['TSLA', '$1.3M', 'SWEEP', 'Market · Tape · Dec 23, 1:26 PM ET']],
  ['periodsort', PeriodSortWidget, { opts: { start: 20261201, end: 20261223 } }, ['FAST', 'Semiconductors', '+88.5%', 'Custom-Period Sort, Dec 1, 2026 to Dec 23, 2026', 'as of Dec 23, 1:25 PM']],
]
describe.each(CASES)('%s', (id, Widget, given, words) => {
  const kind = CAPTURE_KINDS.find((k) => k.id === id)
  const params = given.symbol ? { symbol: given.symbol } : {}
  const boardWith = (opts) => { API['/api/auth/preferences'] = { charts_workspace_layout: JSON.stringify({ widgets: [{ id: 'w', type: id, opts }] }) } }
  afterEach(() => { API['/api/auth/preferences'] = {} })

  it('the / insert is the node the widget sends, and the note draws it without asking for data', async () => {
    boardWith(given.opts || {})
    host(<WidgetDoorContext.Provider value="w"><Widget color="A" opts={given.opts || {}} onOptsChange={() => {}} /></WidgetDoorContext.Provider>, given.symbol)
    if (id === 'periodsort') {   // no button on it (owner 12-29: its footer says how many, and nothing else): its door sends
      await waitFor(() => expect(mountedWidgetDoor('w')?.capture?.()).toBeTruthy())
      const { kind: k, capture, label } = mountedWidgetDoor('w').capture()
      await sendCaptureToJournal(k, capture, { label })
    } else fireEvent.click(await screen.findByLabelText(/^Send (?!to Journal).+ to Journal$/))
    await waitFor(() => expect(sent).toHaveLength(1))
    cleanup()

    const res = await kind.capture(params)
    expect(res.ok, res.message || res.reason).toBe(true)
    const { attrs } = widgetEmbedNode(id, res.payload)
    expect(attrs.params).toEqual(sent[0].params)
    expect(isReconstructable(id, attrs.params)).toBe(true)
    expect(isReconstructable(id, {})).toBe(false)
    expect(paramsPlainText(id, {})).toMatch(/^\[/)
    expect(JSON.stringify(attrs.params)).not.toMatch(/secret|"settings"/)

    asked.length = 0
    const Embed = lists[id] || plots[id]
    const { container } = host(<Embed attrs={attrs} height={320} />)
    for (const w of words) expect(container.textContent).toContain(w)
    await new Promise((r) => setTimeout(r, 30))
    expect(asked.filter((u) => u !== '/api/auth/preferences')).toEqual([])
    expect(container.querySelectorAll('button')).toHaveLength(0)
  })
  it('a failed read adds nothing', async () => {
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (u) => (String(u).includes('preferences') ? real(u) : { ok: false, status: 500, json: async () => ({}) }))
    expect(await kind.capture(params)).toMatchObject({ ok: false })
  })
})

describe('what a capture keeps', () => {
  it('a long pulse is averaged to at most 480 points; the peak still comes from every reading', () => {
    const series = Array.from({ length: 2880 }, (_, i) => ({ t: new Date(NOW + i * 5000).toISOString(), hi: i === 1000 ? 50 : 1, lo: 1 }))
    const thin = thinSeries(series)
    expect(thin).toHaveLength(480)
    expect(thin.at(-1)[0]).toBe(NOW + 2879 * 5000)
    expect(pulseStats(series).peakHi).toBe(50)
  })
  it('a map of a whole market keeps the 1,000 furthest from the middle, extremes included', () => {
    const plot = Array.from({ length: 3000 }, (_, i) => ({ sym: `S${i}`, x: i % 50, y: i === 7 ? 900 : i % 40, size: null, dir: 'up' }))
    const kept = spreadOut(plot)
    expect(kept).toHaveLength(1000)
    expect(kept[0].sym).toBe('S7')
    expect(spreadOut(plot.slice(0, 900))).toHaveLength(900)
  })
  it('a drawn chart takes its axis ink from its canvas, not the site theme', () => {
    const theme = { text: '#eee', muted: '#999', bright: '#fff', elevated: '#111', bg: '#000' }
    expect(canvasInk(theme, { bg: '#0e0f0d' }, undefined)).toBe(theme)
    const cream = canvasInk(theme, { bgMode: 'solid', bg: '#fcf3cf', textColor: '#1f2328' }, '#fcf3cf')
    expect(cream).toMatchObject({ text: '#1f2328', muted: '#3e4a58', bright: '#fff' })
  })
  it('in a note the map does not take the scroll wheel', async () => {
    const res = await CAPTURE_KINDS.find((k) => k.id === 'scatter').capture({})
    host(<plots.scatter attrs={widgetEmbedNode('scatter', res.payload).attrs} />)
    expect(drawn.at(-1).dataZoom).toEqual([])
  })
})
