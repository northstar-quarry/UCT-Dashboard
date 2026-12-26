// RISK: no false "Retrying…", a real Retry; null percentages read "—", never a bare "%";
// sides read as words (quality pass 2026-10-05).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'

let state
const mutate = vi.fn()
vi.mock('../hooks/useMobileSWR', () => ({ default: () => ({ ...state, mutate }) }))
import PortfolioHeat from './PortfolioHeat'

describe('Portfolio Risk states', () => {
  it('a failed read offers Retry and promises nothing', () => {
    state = { data: undefined, error: Object.assign(new Error('x'), { status: 503 }) }
    render(<PortfolioHeat />)
    expect(screen.getByRole('status').textContent).toMatch(/could not be read right now/)
    expect(screen.queryByText(/Retrying/)).toBeNull()
    screen.getByRole('button', { name: 'Retry' }).click()
    expect(mutate).toHaveBeenCalled()
    // a read that failed can be reported from the line itself (components/ReportThis.jsx)
    expect(screen.getByRole('link', { name: 'Report this' })).toBeTruthy()
    cleanup()
  })

  it('"needs a paid plan" is not a failure: no Retry and no report link', () => {
    state = { data: undefined, error: Object.assign(new Error('x'), { status: 402 }) }
    render(<PortfolioHeat />)
    expect(screen.getByRole('status').textContent).toMatch(/part of a paid plan/)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Report this' })).toBeNull()
    cleanup()
  })

  it('a computation the server could not finish (ok:false) says why and offers Retry', () => {
    mutate.mockClear()
    state = { data: { ok: false, reason: 'no account size on file' }, error: undefined }
    render(<PortfolioHeat />)
    expect(screen.getByRole('status').textContent).toMatch(/could not be computed: no account size on file/)
    screen.getByRole('button', { name: 'Retry' }).click()
    expect(mutate).toHaveBeenCalled()
    // the reason is the member's to fix, so there is nothing to report
    expect(screen.queryByRole('link', { name: 'Report this' })).toBeNull()
    cleanup()
  })

  it('a computation that failed with no reason given can be reported', () => {
    state = { data: { ok: false }, error: undefined }
    render(<PortfolioHeat />)
    expect(screen.getByRole('status').textContent).toMatch(/could not be computed right now/)
    expect(screen.getByRole('link', { name: 'Report this' })).toBeTruthy()
    cleanup()
  })

  it('null percentages render a dash, and a long reads "Long"', () => {
    state = { data: { ok: true, risk_heat_pct: null, notional_exposure_pct: null, room_to_add_pct: null,
      per_position: [{ symbol: 'NVDA', side: 'long', dist_to_stop_pct: 4, risk_pct: 1, placeholder_stop: false }],
      by_sector: [], concentration_flags: [], caps: { aggregate_pct: 10 }, account_size_is_default: false }, error: undefined }
    render(<PortfolioHeat />)
    const t = document.body.textContent
    for (const label of ['Risk heat', 'Notional exposure', 'Room to add']) expect(t).toContain(`${label}—`)
    expect(t).not.toMatch(/—%|undefined%|NaN/)
    expect(screen.getByText('Long')).toBeInTheDocument()
  })
})
