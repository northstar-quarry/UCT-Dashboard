// H1 / I1 — the "Your data" panel: closed, it asks the server for nothing; opened, it lists each series with where
// its history begins by name and names a failed fetch.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import MemberDataPanel from './MemberDataPanel'
import { _resetMemberSeriesCatalog, memberSeriesInfo } from '../engine/memberSeries'

afterEach(() => { cleanup(); _resetMemberSeriesCatalog() })

const SERIES = [{
  name: 'FLOWS', ticker: 'MY:FLOWS', kind: 'web', basis: 'recorded', formula: "sym('MY:FLOWS', close)",
  historyBegins: '2026-11-20', lastValueOn: '2026-11-27',
  history: 'Your series MY:FLOWS begins 2026-11-20, the day UCT first recorded it. Its source gives no dates, so nothing before that day is drawn.',
  freshness: { nextDue: '2026-11-30' }, lastError: 'the link answered HTTP 500', lastErrorOn: '2026-11-28',
}]

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })

describe('MemberDataPanel', () => {
  it('closed, it fetches nothing', () => {
    const f = vi.fn(() => ok({ series: [] }))
    render(<MemberDataPanel fetchImpl={f} />)
    expect(f).not.toHaveBeenCalled()
  })

  it('opened, it lists history by name and a failed fetch, and fills the catalog the badge reads', async () => {
    const f = vi.fn(() => ok({ series: SERIES }))
    render(<MemberDataPanel fetchImpl={f} />)
    fireEvent.click(screen.getByRole('button', { name: /Your data/ }))
    await waitFor(() => expect(screen.getByText(/the day UCT first recorded it/)).toBeTruthy())
    expect(f).toHaveBeenCalledWith('/api/member-series', expect.objectContaining({ credentials: 'same-origin' }))
    expect(screen.getByText(/The last fetch, on 2026-11-28, failed: the link answered HTTP 500/)).toBeTruthy()
    expect(memberSeriesInfo('MY:FLOWS').historyBegins).toBe('2026-11-20')
  })

  it('carries no em dash in what a member reads', () => {
    const src = readFileSync('src/components/chart/builder/MemberDataPanel.jsx', 'utf8')
    const ui = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    expect(ui.includes('—')).toBe(false)
  })
})
