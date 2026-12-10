import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import IndicatorDemand from './IndicatorDemand'

const DIGEST = {
  week: '2026-W49', generated_at: '2026-12-01T08:10:00+00:00', build: 'abc123def456', rows: 9, members: 6,
  clusters: 2, window_days: 90, retention_days: 180, stored: true,
  ranked: [
    { key: 'k1', rank: 1, gate: 'unsupported:other-symbol', members: 3, count: 4, score: 3, last_seen: '2026-12-01',
      first_seen: '2026-11-30', status: 'resolved', fixed_in: 'abc123def456', kinds: { refusal: 4 }, lanes: { door: 4 },
      likely_cause: 'conversation_preflight (the pre-flight)', examples: ['plot AAPL on this chart'], cost_usd: 0, builds: ['b1'] },
    { key: 'k2', rank: 2, gate: null, members: 1, count: 1, score: 1, last_seen: '2026-12-01', first_seen: '2026-12-01',
      status: 'not_replayable', kinds: { clarify: 1 }, lanes: { formula: 1 }, likely_cause: 'questions',
      examples: ['a fast cross'], cost_usd: 0.01, builds: [] },
  ],
  operational: { 'rate:busy': 2 },
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('IndicatorDemand admin page', () => {
  it('shows the ranked fix list with examples, causes and the fixed-in mark', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(DIGEST) }))
    vi.stubGlobal('fetch', fetchMock)
    render(<IndicatorDemand />)
    await waitFor(() => expect(screen.getAllByTestId('demand-row')).toHaveLength(2))
    const [first, second] = screen.getAllByTestId('demand-row')
    expect(first.textContent).toMatch(/unsupported:other-symbol/)
    expect(first.textContent).toMatch(/Fixed in abc123def456/)
    expect(second.dataset.status).toBe('not_replayable')
    expect(screen.getAllByTestId('demand-examples')[0].textContent).toBe('plot AAPL on this chart')
    expect(screen.getByText('rate:busy')).toBeTruthy()
    const digestCalls = () => fetchMock.mock.calls.map((c) => c[0]).filter((u) => u.includes('/digest'))
    expect(digestCalls()).toEqual(['/api/admin/indicator-demand/digest'])
    fireEvent.click(screen.getByTestId('demand-live'))
    await waitFor(() => expect(digestCalls().at(-1)).toBe('/api/admin/indicator-demand/digest?live=1'))
  })

  it('says so when the API refuses (a member is 403)', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 403 })))
    render(<IndicatorDemand />)
    // the digest and the learning set each say so
    await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toMatch(/digest \(Error: HTTP 403/))
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toMatch(/learning set \(Error: HTTP 403/)
  })
})
