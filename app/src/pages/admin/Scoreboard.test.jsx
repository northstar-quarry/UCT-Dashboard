import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import Scoreboard from './Scoreboard'

const BOARD = {
  published: true, schema: 'uct.admin-scoreboard/1', published_at: '2026-12-12T22:00:00Z',
  eval: [{ arm: 'N100-2931c7', commit: '2931c7edbccc', at: '2026-12-12T17:09:02', ideas: 100, headline: 63, strict: 58,
    mean: 60, p50_s: 11.2, p90_s: 28.2, raw_p50_s: 12.4, raw_p90_s: 30.7, turns: 150 }],
  live_check: [{ commit: '998311762ce5', at: '2026-12-12T16:45:14', complete: true, passed: 12, asks: 13, p50_s: 19.5, max_s: 66.9, usd: 1.8 }],
  census: [{ name: 'census13', commit: '998311762c', scripts: 5091, servable: 4279, served: 2120, coverage: 49.5 }],
  alerts: { at: '2026-12-12T21:36:53', commit: '20d962b5b1', options: 632, options_equal: 632, chart_fires: 75867, missed: 0,
    extra: 0, unoffered: 0, by: { 'builtin/5': { options: 293, options_equal: 293, chart_fires: 41320, missed: 0, extra: 0 } } },
}

afterEach(() => { vi.unstubAllGlobals() })

const serve = (body, ok = true, status = 200) => vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok, status, json: () => Promise.resolve(body) })))

describe('Scoreboard', () => {
  it('shows the eval per commit, the live check, census coverage and alert parity from the admin route', async () => {
    serve(BOARD)
    render(<Scoreboard />)
    await waitFor(() => expect(screen.getByTestId('scoreboard-eval')).toBeInTheDocument())
    expect(fetch).toHaveBeenCalledWith('/api/admin/scoreboard', { credentials: 'include' })
    const ev = screen.getByTestId('scoreboard-eval').textContent
    for (const s of ['2931c7edbc', '63', '58', '60.0', '11.2 s', '28.2 s']) expect(ev).toContain(s)
    expect(screen.getByTestId('scoreboard-live').textContent).toContain('12/13')
    expect(screen.getByTestId('scoreboard-census').textContent).toContain('49.5%')
    expect(screen.getByTestId('scoreboard-alerts-total').textContent).toMatch(/632\/632 alert options/)
  })

  it('says when nothing is published, and shows a refusal as an error', async () => {
    serve({ published: false })
    const { unmount } = render(<Scoreboard />)
    await waitFor(() => expect(screen.getByTestId('scoreboard-unpublished')).toBeInTheDocument())
    unmount()
    serve({ detail: 'Admin access required' }, false, 403)
    render(<Scoreboard />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/HTTP 403/))
  })
})
