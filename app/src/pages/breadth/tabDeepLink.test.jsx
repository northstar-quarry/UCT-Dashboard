/**
 * `?tab=charts` (and any other resolved tab key) used to be silently ignored on
 * load — reloading a link to Charts always reset to Monitor. This is a one-shot
 * initial read. It must never open a tab the visitor cannot reach (e.g. the
 * retired Views key `?tab=heatmap`), and an explicit `?tab=` beats the retired
 * Views link redirect (`legacyViewsLink.js`) for the initial tab.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="echart" /> }))
vi.mock('../positioning/PositioningTab', () => ({ default: () => <div data-testid="cot-data" /> }))
vi.mock('../BreadthCharts', () => ({ default: () => <div data-testid="v1-charts" /> }))
vi.mock('./today/TodayTab', () => ({ default: () => <div data-testid="today-tab" /> }))
vi.mock('./analogues/AnaloguesTab', () => ({ default: () => <div data-testid="analogues-tab" /> }))
vi.mock('../../hooks/useFlagged', () => ({
  useFlagged: () => ({ flagged: [], toggle: () => {}, remove: () => {}, isFlagged: () => false,
                       isShared: false, toggleShare: () => {}, flaggedName: 'Flagged',
                       renameFlagged: () => {} }),
}))
vi.mock('../../hooks/useLiveBreadth', () => ({
  useLiveBreadth: () => ({ row: null, stamp: null, superseded: true }),
  formatLiveClock: () => 'now',
}))

const ROWS = Array.from({ length: 40 }, (_, i) => ({
  date: `2026-08-${String(40 - i).padStart(2, '0')}`,
  breadth_score: 70 - (i % 10), uct_exposure: 60, pct_above_50sma: 55,
  up_4pct_today: 200, down_4pct_today: 100, vix: 16,
}))
vi.mock('swr', () => ({
  default: () => ({ data: { rows: ROWS, days: 90 }, isLoading: false, error: null, mutate: () => {} }),
  useSWRConfig: () => ({ mutate: () => {} }),
}))

const isAdminRef = vi.hoisted(() => ({ current: false }))
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: { role: isAdminRef.current ? 'admin' : 'user' } }),
}))

import Breadth from '../Breadth'

const mount = (path) => render(<MemoryRouter initialEntries={[path]}><Breadth /></MemoryRouter>)
const tab = (label) => screen.getByRole('button', { name: label })

describe('?tab= opens the requested Breadth sub-tab on load', () => {
  it('a bare /breadth still opens the Monitor (control — the read is additive, not a takeover)', () => {
    isAdminRef.current = false
    mount('/breadth')
    expect(tab('Monitor').className).toMatch(/tabActive/)
  })

  it('?tab=charts opens Charts on the very first render', async () => {
    isAdminRef.current = false
    mount('/breadth?tab=charts')
    expect(tab('Charts').className).toMatch(/tabActive/)
    expect(await screen.findByTestId('v1-charts')).toBeInTheDocument()  // lazy tab (2026-12-27): its code loads first
  })

  it('?tab=cot opens Positioning', async () => {
    isAdminRef.current = false
    mount('/breadth?tab=cot')
    expect(tab('Positioning').className).toMatch(/tabActive/)
    expect(await screen.findByTestId('cot-data')).toBeInTheDocument()  // lazy tab (2026-12-27): its code loads first
  })

  it('an unrecognised ?tab= value falls through to the ordinary default, not a crash', () => {
    isAdminRef.current = false
    mount('/breadth?tab=not_a_real_tab')
    expect(tab('Monitor').className).toMatch(/tabActive/)
  })

  it('?tab=overview opens Today', () => {
    isAdminRef.current = false
    mount('/breadth?tab=overview')
    expect(tab('Today').className).toMatch(/tabActive/)
    expect(screen.getByTestId('today-tab')).toBeInTheDocument()
  })

  it('⭐ ?tab=analogues opens Charts (Analogues folded into it, 2026-12-02) for a member', async () => {
    isAdminRef.current = false
    mount('/breadth?tab=analogues')
    expect(tab('Charts').className).toMatch(/tabActive/)
    expect(await screen.findByTestId('v1-charts')).toBeInTheDocument()  // lazy tab (2026-12-27): its code loads first
    expect(screen.queryByRole('button', { name: 'Analogues' })).toBeNull()
  })

  it('…and for an admin, the same', () => {
    isAdminRef.current = true
    mount('/breadth?tab=analogues')
    expect(tab('Charts').className).toMatch(/tabActive/)
  })

  it('⛔ the retired ?tab=heatmap (Views) falls through to the default — no Views tab exists', () => {
    isAdminRef.current = false
    mount('/breadth?tab=heatmap')
    expect(screen.queryByRole('button', { name: 'Views' })).toBeNull()
    expect(tab('Monitor').className).toMatch(/tabActive/)
  })

  it('an explicit ?tab= wins over a retired Views link for the initial tab', () => {
    // ?view=clock alone redirects to Charts (breadthUrlRoute.test.jsx); a direct tab request
    // is more specific than "this link happens to carry old Views state".
    isAdminRef.current = false
    mount('/breadth?tab=cot&view=clock')
    expect(tab('Positioning').className).toMatch(/tabActive/)
  })
})
