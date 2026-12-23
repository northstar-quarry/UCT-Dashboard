// The notebook's picture cards: each command freezes finished figures, and the note draws them with no request for data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { CAPTURE_KINDS, widgetEmbedNode } from '../../../journal-2-0/lib/notebookWidgets'
import { isReconstructable, paramsPlainText } from '../../../../widgets/registry'
import VisualEmbed, { clockMarks } from '../../../journal-2-0/components/notebook/VisualEmbed'
import { buildRibbon, buildTide, buildToday, buildWeek, thin, WEEK_NAMES } from './visualCapture'
import { sessionOpenEpoch } from '../../../breadth/today/intradayPanels'

const OPEN = sessionOpenEpoch('2026-12-22')
const row = (date, over = {}) => ({ date, breadth_score: 82, uct_exposure: 20, pct_above_50sma: 39.1, pct_above_20ema: 47, advancing: 1300, declining: 1200,
  up_4pct_today: 40, down_4pct_today: 100, new_52w_highs: 30, new_52w_lows: 20, vix: 18, ...over })
const ROWS = [row('2026-12-22', { breadth_score: 30 }), row('2026-12-21'), row('2026-12-18')]
const line = (a, b) => [0, 1, 2, 3].map((i) => [OPEN + i * 3600, a + ((b - a) * i) / 3])
const PATH = { pct_above_50sma: line(39, 38.4), up_4pct_today: line(10, 46), down_4pct_today: line(20, 234), advancing: line(1000, 1229), declining: line(900, 1361) }
const TIDE = { session: '2026-12-23', totals: { net_call_premium: -17300000, net_put_premium: 179200000, net_premium: -196500000 },
  minutes: ['07:30', '09:29', '09:30', '09:31', '10:44'].map((t, i) => ({ t, cum_net_call_premium: -i * 1e6, cum_net_put_premium: i * 4e7 })) }
const CAL = { days: { '2026-12-21': { bmo: [], amc: [], tbd: [], econ: [], fed: [] },
  '2026-12-22': { bmo: [{ sym: 'PAYX', mc_b: 39 }, { sym: 'PAYX' }], amc: [{ sym: 'KBH', mc_b: 2.3 }], tbd: [], fed: [{ time: '9:30 AM', event: 'Fed Cook Speech' }],
    econ: [...Array(6)].map((_, i) => ({ time: '10:00 AM', event: `Minor ${i}` })).concat({ time: '8:30 AM', event: 'GDP', estimate: '4.3%', prior: '2.2%', is_key: true }) } } }
const API = { '/api/breadth-monitor': { rows: ROWS }, '/api/breadth-monitor/session-path/2026-12-22': { ok: true, date: '2026-12-22', path: PATH },
  '/api/options/market-tide': TIDE, '/api/calendar': CAL }
const asked = []
const real = globalThis.fetch
beforeEach(() => {
  asked.length = 0
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-22T21:30:00Z'))
  globalThis.fetch = vi.fn(async (u) => { const k = String(u).split('?')[0]; asked.push(k); const b = API[k]; return { ok: !!b, status: b ? 200 : 404, json: async () => b, text: async () => '' } })
})
afterEach(() => { cleanup(); vi.useRealTimers(); globalThis.fetch = real })

const KINDS = CAPTURE_KINDS.filter((k) => k.as === 'visual')

describe('the picture cards', () => {
  it.each(KINDS.map((k) => [k.id, k]))('%s inserts a frozen picture that draws without asking for data', async (_, kind) => {
    const res = await kind.capture({})
    expect(res.ok, res.message || res.reason).toBe(true)
    const { attrs } = widgetEmbedNode(kind.as, res.payload)
    expect(attrs.widgetId).toBe('visual')
    expect(attrs.params.title).toBe(kind.title)
    expect(isReconstructable('visual', attrs.params)).toBe(true)
    expect(paramsPlainText('visual', attrs.params)).toContain(kind.title)
    asked.length = 0
    const { container } = render(<VisualEmbed attrs={attrs} height={420} />)
    expect(screen.getByRole('figure').getAttribute('aria-label')).toContain(kind.title)
    expect(container.textContent).not.toContain('could not be drawn')
    expect(container.innerHTML).not.toMatch(/NaN|undefined/)
    expect(asked.filter((u) => !/preferences|workspace/.test(u))).toEqual([])
  })

  it('a dead answer inserts nothing', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('down') })
    for (const k of KINDS) expect((await k.capture({})).ok).toBe(false)
  })

  it('the ribbon keeps each session color as the page decided it that day, oldest first', () => {
    const { data, day } = buildRibbon(ROWS, null)
    expect(day).toBe('2026-12-22')
    expect(data.dates).toEqual(['2026-12-18', '2026-12-21', '2026-12-22'])
    expect(data.rows.find((r) => r.label === 'Health')?.tiers).toEqual(['g3', 'g3', 'r2'])
  })

  it('a reading the live row only carries is not colored as today, and its last number is marked', () => {
    const live = { row: row('2026-12-23', { breadth_score: 58, vix: 17.22 }), clock: '1:55 PM', carried: ['vix'] }
    const payload = buildRibbon(ROWS, live)
    const [vix, health] = ['VIX', 'Health'].map((l) => payload.data.rows.find((r) => r.label === l))
    expect([vix.tiers.length, vix.tiers.at(-1), vix.values.at(-1), vix.held]).toEqual([4, '', '—', '17.22'])
    expect(vix.tiers.at(-2)).not.toBe('')
    expect([health.values.at(-1), health.held]).toEqual(['58', undefined])
    const { container } = render(<VisualEmbed attrs={{ params: payload }} height={420} />)
    expect([...container.querySelectorAll('[data-held]')].map((e) => e.textContent)).toEqual(['17.22'])
  })

  it('today reads a pair as its net against the prior close, and leaves out a reading with no samples', () => {
    const cards = buildToday(ROWS, '2026-12-22', PATH).data.cards
    const c = cards.find((x) => /4% up/.test(x.label))
    expect([c.value, c.change, c.tone, c.detail]).toEqual(['−188', '−128', 'loss', '46 up 4% · 234 down 4%'])
    expect(cards.some((x) => x.label === 'Health')).toBe(false)
    expect(buildToday(ROWS, '2026-12-22', {})).toBe(null)
  })

  it('the tide starts at the open and says which way each figure leans', () => {
    const p = buildTide(TIDE)
    expect(p.data.pts[0][0]).toBe('09:30')
    expect(p.data.figures.map((f) => f.tone)).toEqual(['loss', 'loss', 'loss'])
    expect(buildTide({ minutes: [] })).toBe(null)
  })

  it('the week lists a company once and keeps the key event when it has to choose', () => {
    const d = buildWeek(CAL).data.days[1]
    expect(d.names.map((n) => n.sym)).toEqual(['PAYX', 'KBH'])
    expect(d.events[0]).toMatchObject({ name: 'GDP', key: true, figures: 'est 4.3% · prior 2.2%' })
    expect(d.events.some((e) => e.name === 'Fed Cook Speech')).toBe(true)
    expect([d.events.length, d.moreEvents, d.moreNames, WEEK_NAMES]).toEqual([5, 3, 0, 6])
  })

  it('a session that is not today is not called today', () => {
    expect(buildToday(ROWS, '2026-12-22', PATH).title).toBe('Breadth today')
    vi.setSystemTime(new Date('2026-12-23T16:00:00Z'))
    expect(buildToday(ROWS, '2026-12-22', PATH).title).toBe('Breadth session')
  })

  it('the tide labels round clock times', () => {
    const t = Array.from({ length: 90 }, (_, i) => `${String(9 + Math.floor((30 + i) / 60)).padStart(2, '0')}:${String((30 + i) % 60).padStart(2, '0')}`)
    expect(clockMarks(t, 6).map((i) => t[i])).toEqual(['09:30', '09:45', '10:00', '10:15', '10:30', '10:45'])
    expect(clockMarks(t, 3).map((i) => t[i])).toEqual(['09:30', '10:00', '10:30'])
  })

  it('thinning keeps the first and last points', () => {
    const t = thin(Array.from({ length: 391 }, (_, i) => i), 160)
    expect([t.length, t[0], t[159]]).toEqual([160, 0, 390])
  })
})
