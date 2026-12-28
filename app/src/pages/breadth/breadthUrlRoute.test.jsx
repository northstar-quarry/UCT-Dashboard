/**
 * The door old links walk through: a real `/breadth?…` link, opened on the real page.
 *
 * The Views tab was retired 2026-11-30, but its `?view=` / `?compare=` links are out in the
 * world (the Discord bot posted them). They must still land on the tab that now holds what they
 * showed — `legacyViewsLink.js` owns the mapping, `Breadth.jsx` applies it once on load:
 *
 *   ?view=clock|divergence|rotation|ribbon  → ?tab=charts&study=<same>   (Charts studies)
 *   ?view=analogues                         → ?tab=analogues
 *   any other recognised ?view=, or ?compare= → ?tab=overview            (Today)
 *
 * and the dead `view`/`date`/`compare`/`days` keys are dropped so the link stops pointing at a
 * tab that no longer exists. `breadthUrlState.test.js` proves the parsing; this mounts `Breadth`
 * on a query string and reads the page AND the rewritten query.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="echart" /> }))
vi.mock('../positioning/PositioningTab', () => ({ default: () => <div data-testid="tab-cot" /> }))
vi.mock('./today/TodayTab', () => ({ default: () => <div data-testid="tab-today" /> }))
vi.mock('./analogues/AnaloguesTab', () => ({ default: () => <div data-testid="tab-analogues" /> }))
// Charts reads `?study=` ONCE, on mount — so the stand-in does exactly that, and records what it
// saw. A Charts that mounted before the rewrite landed would record nothing.
vi.mock('../BreadthCharts', async () => {
  const { useState } = await import('react')
  const { useSearchParams } = await import('react-router-dom')
  return {
    default: function ChartsStub() {
      const [params] = useSearchParams()
      const [study] = useState(() => params.get('study'))
      return <div data-testid="tab-charts" data-study={study ?? ''} />
    },
  }
})
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { role: 'user' } }) }))
vi.mock('../../hooks/useFlagged', () => ({
  useFlagged: () => ({ flagged: [], toggle: () => {}, remove: () => {}, isFlagged: () => false,
                       isShared: false, toggleShare: () => {}, flaggedName: 'Flagged',
                       renameFlagged: () => {} }),
}))
vi.mock('../../hooks/useLiveBreadth', () => ({
  useLiveBreadth: () => ({ row: null, stamp: null, superseded: true }),
  formatLiveClock: () => 'now',
}))

const ROWS = Array.from({ length: 40 }, (_, i) => {
  const day = new Date(Date.UTC(2026, 7, 28) - i * 86400000)
  return {
    date: day.toISOString().slice(0, 10),
    breadth_score: 70 - (i % 9), uct_exposure: 60, pct_above_50sma: 55 - i,
    pct_above_200sma: 50, up_4pct_today: 200, down_4pct_today: 90, vix: 16,
  }
})
vi.mock('swr', () => ({
  default: () => ({ data: { rows: ROWS, days: 90 }, isLoading: false, error: null, mutate: () => {} }),
  useSWRConfig: () => ({ mutate: () => {} }),
}))

import Breadth from '../Breadth'

// MemoryRouter keeps its own stack, so the query is read through the router.
function LocationProbe() {
  return <div data-testid="probe-search">{useLocation().search}</div>
}
const query = () => new URLSearchParams(screen.getByTestId('probe-search').textContent)

const at = (q) => render(
  <MemoryRouter initialEntries={[`/breadth${q}`]}>
    <Breadth />
    <LocationProbe />
  </MemoryRouter>,
)
const tab = (label) => screen.getByRole('button', { name: label })
const DEAD_KEYS = ['view', 'date', 'compare', 'days']

beforeEach(() => { localStorage.clear() })

describe('a retired chart-lens link lands on the matching Charts study', () => {
  for (const study of ['clock', 'divergence', 'rotation', 'ribbon']) {
    it(`?view=${study} → Charts, ?tab=charts&study=${study}, and Charts mounts holding it`, async () => {
      at(`?view=${study}`)
      expect(tab('Charts').className).toMatch(/tabActive/)
      await waitFor(() => expect(query().get('tab')).toBe('charts'))
      expect(query().get('study')).toBe(study)
      // ⛔ Charts reads `?study=` once on mount — it must have mounted AFTER the rewrite.
      // (Charts is lazy since 2026-12-27, so it is found once its code is in, not got synchronously)
      expect(await screen.findByTestId('tab-charts')).toHaveAttribute('data-study', study)
      expect(screen.getAllByTestId('tab-charts')).toHaveLength(1)
    })
  }
})

describe('the other retired links', () => {
  it('?view=analogues → Charts, on the regime map (Analogues folded into Charts, 2026-12-02)', async () => {
    at('?view=analogues')
    expect(tab('Charts').className).toMatch(/tabActive/)
    await waitFor(() => expect(query().get('tab')).toBe('charts'))
    expect(query().get('mode')).toBe('regimes')
    expect(query().has('study')).toBe(false)
  })

  it('?tab=analogues → Charts, on the regime map', async () => {
    at('?tab=analogues')
    expect(tab('Charts').className).toMatch(/tabActive/)
    await waitFor(() => expect(query().get('tab')).toBe('charts'))
    expect(query().get('mode')).toBe('regimes')
  })

  it('a board ?view= (e.g. rings, treemap) → Today', async () => {
    for (const board of ['rings', 'treemap']) {
      at(`?view=${board}`)
      expect(tab('Today').className).toMatch(/tabActive/)
      expect(screen.getByTestId('tab-today')).toBeTruthy()
      await waitFor(() => expect(query().get('tab')).toBe('overview'))
      expect(query().has('study')).toBe(false)
      document.body.innerHTML = ''
    }
  })

  it('a ?compare= quad → Today, even when its panes include a chart lens', async () => {
    at('?compare=clock,divergence,events,analogues')
    expect(tab('Today').className).toMatch(/tabActive/)
    await waitFor(() => expect(query().get('tab')).toBe('overview'))
    expect(query().has('study')).toBe(false)
  })
})

describe('the rewrite drops the dead Views keys and nothing else', () => {
  it('view/date/compare/days are removed; an unrelated param survives', async () => {
    at('?view=clock&date=2026-08-20&days=180&ref=discord')
    await waitFor(() => expect(query().get('tab')).toBe('charts'))
    for (const k of DEAD_KEYS) expect(query().has(k), `${k} was left in the link`).toBe(false)
    expect(query().get('ref')).toBe('discord')
  })

  it('a compare link sheds its quad', async () => {
    at('?compare=ribbon,bogus&days=365')
    await waitFor(() => expect(query().get('tab')).toBe('overview'))
    for (const k of DEAD_KEYS) expect(query().has(k)).toBe(false)
  })
})

describe('an absent or invalid link is today’s behaviour exactly', () => {
  it('a bare /breadth opens the Monitor with its Time Navigator date box, and writes nothing', () => {
    at('')
    expect(tab('Monitor').className).toMatch(/tabActive/)
    expect(screen.getByPlaceholderText('M/D/YYYY')).toBeTruthy()
    expect(screen.getByTestId('probe-search').textContent).toBe('')
  })

  it('an unknown ?view= is IGNORED, not fatal — the page opens on the Monitor', () => {
    at('?view=bogus')
    expect(tab('Monitor').className).toMatch(/tabActive/)
    expect(screen.getByPlaceholderText('M/D/YYYY')).toBeTruthy()
  })

  it('no Views tab is rendered for any old link', () => {
    at('?view=clock')
    expect(screen.queryByRole('button', { name: 'Views' })).toBeNull()
  })
})
