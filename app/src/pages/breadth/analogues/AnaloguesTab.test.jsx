/**
 * Analogues tab — synthetic responses only (no real market values).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import AnaloguesTab from './AnaloguesTab'
import { analoguesTabKey, EVENT_STUDIES_KEY, fmtSigned, fmtShare, fmtDate, headlineFor, HORIZONS } from './analoguesFormat'

const fwd = (i) => ({ fwd_5d: i % 3 === 0 ? -1 : 1, fwd_10d: 2, fwd_20d: i % 4 === 0 ? -2.5 : 3.25, fwd_60d: i < 2 ? undefined : 5 })
const closest = Array.from({ length: 12 }, (_, i) => ({
  date: `2010-03-${String(i + 1).padStart(2, '0')}`,
  similarity: 90 - i, distance: 0.1 + i / 100,
  metrics_then: { pct_above_50sma: 40 + i, vix: 20 },
  forward_returns: Object.fromEntries(Object.entries(fwd(i)).filter(([, v]) => v !== undefined)),
}))
const analogues = {
  reference_date: '2099-01-02', reference_kind: 'live', reference_metrics: { pct_above_50sma: 45, vix: 18 },
  analogues: closest.slice(0, 10), closest, top_n: 10,
  history_start: '2008-01-02', history_end: '2099-01-01', history_sessions: 4000,
  summary: { n: 12, horizons: {
    fwd_5d: { n: 12, higher: 8, share_higher: 0.6667, median: 1, worst: -1, best: 1, base: { n: 3990, share_higher: 0.55, median: 0.3 } },
    fwd_10d: { n: 12, higher: 12, share_higher: 1, median: 2, worst: 2, best: 2, base: { n: 3980, share_higher: 0.57, median: 0.5 } },
    fwd_20d: { n: 12, higher: 9, share_higher: 0.75, median: 3.25, worst: -2.5, best: 3.25, base: { n: 3970, share_higher: 0.6, median: 1.1 } },
    fwd_60d: { n: 10, higher: 10, share_higher: 1, median: 5, worst: 5, best: 5, base: { n: 3930, share_higher: 0.65, median: 2.2 } },
  } },
  base_rate: {
    fwd_5d: { n: 3990, share_higher: 0.55, median: 0.3 }, fwd_10d: { n: 3980, share_higher: 0.57, median: 0.5 },
    fwd_20d: { n: 3970, share_higher: 0.6, median: 1.1 }, fwd_60d: { n: 3930, share_higher: 0.65, median: 2.2 },
  },
  features_used: [{ key: 'pct_above_50sma', label: '% above 50-day MA', weight: 2, coverage: 1 },
    { key: 'hi_ratio', label: '% at 52-week highs', weight: 1, coverage: 0.99 }],
  features_excluded: [], forward_basis: 'SPY daily close',
}
const events = {
  history_start: '2008-01-02', sessions: 4000, cooldown: 10, base_rate: analogues.base_rate,
  events: [
    { key: 'zweig', label: 'Zweig Breadth Thrust', occurrences: 4, measurable_sessions: 3900, last_date: '2020-04-01',
      forward: { fwd_20d: { n: 4, share_higher: 0.75, median: 2 }, fwd_60d: { n: 4, share_higher: 1, median: 6 } } },
    { key: 'atrFroth', label: 'ATR Extension Froth', occurrences: 0, measurable_sessions: 0, last_date: null, forward: {} },
  ],
}

function stub(routes) {
  const f = vi.fn(async (url) => {
    const hit = Object.entries(routes).find(([k]) => url === k)
    if (!hit) return { ok: false, status: 404, json: async () => ({}) }
    const [, body] = hit
    if (body?.__status) return { ok: false, status: body.__status, json: async () => ({ detail: 'x' }) }
    return { ok: true, status: 200, json: async () => body }
  })
  vi.stubGlobal('fetch', f)
  return f
}
const wrap = (ui) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>)
const LIVE = { row: { date: '2099-01-02' } }

afterEach(() => { vi.unstubAllGlobals() })

describe('analoguesFormat', () => {
  it('formats signed returns, shares and dates', () => {
    expect(fmtSigned(1.234)).toBe('+1.2%')
    expect(fmtSigned(-0.44)).toBe('−0.4%')
    expect(fmtSigned(null)).toBe('—')
    expect(fmtShare(0.666)).toBe('67%')
    expect(fmtDate('2008-01-02')).toBe('Jan 2, 2008')
    expect(headlineFor(analogues.summary, HORIZONS[2])).toBe('9 of the 12 closest days were higher 20 sessions later')
  })
  it('asks for live only when there is a live row', () => {
    expect(analoguesTabKey(true)).toMatch(/top_n=10&date=live$/)
    expect(analoguesTabKey(false)).not.toMatch(/date=/)
  })
})

describe('AnaloguesTab', () => {
  it('renders the live header, headline, base rate, strip, matches table and event table', async () => {
    const f = stub({ [analoguesTabKey(true)]: analogues, [EVENT_STUDIES_KEY]: events })
    wrap(<AnaloguesTab live={LIVE} />)
    expect(await screen.findByTestId('analogues-subject')).toHaveTextContent(
      'Matching today (live) against every session since Jan 2, 2008')
    expect(screen.getByTestId('analogues-headline')).toHaveTextContent('9 of the 12 closest days were higher 20 sessions later')
    const stats = screen.getByTestId('analogues-stats')
    expect(stats).toHaveTextContent('Median +3.3%')
    expect(stats).toHaveTextContent('worst −2.5%')
    expect(stats).toHaveTextContent('all days since 2008: 60% higher, median +1.1%')
    expect(within(screen.getByTestId('analogues-strip')).getAllByTestId(/analogues-dot-/)).toHaveLength(12)
    expect(screen.getAllByTestId(/^analogues-card-/)).toHaveLength(10)
    expect(screen.getByTestId('analogues-dot-2010-03-02')).toHaveAttribute('aria-label', 'Mar 2, 2010 · 89% match · +3.3%')
    expect(within(screen.getByTestId('analogues-matches')).getByTestId('analogues-card-2010-03-02').closest('tr')).toHaveTextContent('89%+3.3%')
    expect(f.mock.calls.map(c => c[0])).toContain(analoguesTabKey(true))

    const table = await screen.findByTestId('events-table')
    expect(within(table).getByTestId('event-row-zweig')).toHaveTextContent('Zweig Breadth Thrust4')
    expect(within(table).getByTestId('event-row-zweig')).toHaveTextContent('75%')
    expect(within(table).getByTestId('event-row-atrFroth')).toHaveTextContent('Not in history')
    expect(within(table).getByTestId('event-row-base')).toHaveTextContent('All sessions')
    // methodology sits behind 'How this works', not as a permanent wall of text
    expect(screen.queryByTestId('analogues-footnote')).toBeNull()
    fireEvent.click(screen.getByTestId('analogues-how'))
    expect(screen.getByTestId('analogues-footnote')).toHaveTextContent('Similarity uses 2 measures')
    expect(screen.getByTestId('analogues-footnote')).toHaveTextContent('rebuilt from price history')
  })

  it('horizon tabs drive the headline and the strip; gold marks only the chosen chip', async () => {
    stub({ [analoguesTabKey(false)]: analogues, [EVENT_STUDIES_KEY]: events })
    wrap(<AnaloguesTab />)
    await screen.findByTestId('analogues-headline')
    expect(screen.getByTestId('analogues-chip-20D')).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByTestId('analogues-chip-60D'))
    expect(screen.getByTestId('analogues-headline')).toHaveTextContent('10 of the 10 closest days were higher 60 sessions later')
    expect(screen.getByTestId('analogues-chip-60D')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('analogues-chip-20D')).toHaveAttribute('aria-selected', 'false')
    // two matches have no 60D yet → 10 dots
    expect(screen.getAllByTestId(/analogues-dot-/)).toHaveLength(10)
  })

  it('a match row expands into the then-vs-now table, and more rows on request', async () => {
    stub({ [analoguesTabKey(false)]: analogues, [EVENT_STUDIES_KEY]: events })
    wrap(<AnaloguesTab />)
    fireEvent.click(await screen.findByTestId('analogues-card-2010-03-02'))
    const cmp = screen.getByTestId('analogues-compare-2010-03-02')
    expect(cmp).toHaveTextContent('% above 50-day MA')
    expect(cmp).toHaveTextContent('Then')
    fireEvent.click(screen.getByText('Show all 12'))
    expect(screen.getAllByTestId(/^analogues-card-/)).toHaveLength(12)
  })

  it('says when it is matching a stored close instead of live', async () => {
    stub({ [analoguesTabKey(true)]: { ...analogues, reference_kind: 'close', reference_date: '2099-01-01' },
      [EVENT_STUDIES_KEY]: events })
    wrap(<AnaloguesTab live={LIVE} />)
    expect(await screen.findByTestId('analogues-subject')).toHaveTextContent('Matching the Jan 1, 2099 close against every session')
  })

  it('shows an empty state', async () => {
    stub({ [analoguesTabKey(false)]: { ...analogues, analogues: [], closest: [], summary: null },
      [EVENT_STUDIES_KEY]: { ...events, events: [] } })
    wrap(<AnaloguesTab />)
    expect(await screen.findByTestId('analogues-empty')).toBeInTheDocument()
    expect(await screen.findByTestId('events-empty')).toBeInTheDocument()
  })

  it('shows a paywall and an outage as errors, never as empty', async () => {
    stub({ [analoguesTabKey(false)]: { __status: 402 }, [EVENT_STUDIES_KEY]: { __status: 500 } })
    wrap(<AnaloguesTab />)
    expect(await screen.findByTestId('analogues-error')).toHaveTextContent('requires a paid plan')
    expect(await screen.findByTestId('events-error')).toHaveTextContent('could not be read right now')
  })

  it('states the next-close entry rule on both cards, in the words the server sends', async () => {
    const RULE = 'Breadth is published after the close; returns start at the next session\'s close.'
    stub({ [analoguesTabKey(false)]: { ...analogues, forward_entry: 'next_close', forward_rule: RULE },
      [EVENT_STUDIES_KEY]: { ...events, forward_entry: 'next_close', forward_rule: RULE } })
    wrap(<AnaloguesTab />)
    expect(await screen.findByTestId('events-hint')).toHaveTextContent(RULE)
    fireEvent.click(await screen.findByTestId('analogues-how'))
    expect(screen.getByTestId('analogues-footnote')).toHaveTextContent(RULE)
  })

  it('shows loading first', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    wrap(<AnaloguesTab />)
    expect(screen.getByTestId('analogues-loading')).toBeInTheDocument()
    expect(screen.getByTestId('events-loading')).toBeInTheDocument()
  })
})
