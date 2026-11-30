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

  // I4 — a key goes in once and never comes back: listed masked, the field cleared as it is sent, the answer masked
  it('lists saved keys masked, clears the key as it is sent, and never shows it back', async () => {
    const secret = ['vk', 'fake', String(Date.now()), 'zz9'].join('-')
    const keys = [{ name: 'FMP', host: 'financialmodelingprep.com', placement: 'query', param: 'apikey',
      masked: '••••A1B2', readable: true, usedBy: ['MY:EPS'] }]
    const posted = []
    const f = vi.fn((path, opts = {}) => {
      if (path.endsWith('/keys') && opts.method === 'POST') {
        posted.push(JSON.parse(opts.body))
        return ok({ key: { name: 'NEWKEY', host: 'data.example.com', masked: '••••' + secret.slice(-4) } })
      }
      if (path.endsWith('/keys')) return ok({ keys })
      return ok({ series: [], ownData: [{ ticker: 'MY:OWN_ENTRIES', words: 'positions you opened', formula: "sym('MY:OWN_ENTRIES', close)" }] })
    })
    const { container } = render(<MemberDataPanel fetchImpl={f} />)
    fireEvent.click(screen.getByRole('button', { name: /Your data/ }))
    await waitFor(() => expect(screen.getByText(/••••A1B2/)).toBeTruthy())
    expect(screen.getByText(/Used by MY:EPS/)).toBeTruthy()
    expect(screen.getByText("sym('MY:OWN_ENTRIES', close)")).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'NEWKEY' } })
    fireEvent.change(screen.getByLabelText('Vendor address'), { target: { value: 'data.example.com' } })
    const keyInput = screen.getByLabelText('Key')
    expect(keyInput.getAttribute('type')).toBe('password')
    fireEvent.change(keyInput, { target: { value: secret } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    expect(keyInput.value).toBe('')
    await waitFor(() => expect(screen.getByText(/Key NEWKEY saved for data.example.com/)).toBeTruthy())
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ name: 'NEWKEY', key: secret, host: 'data.example.com', placement: 'query', param: 'apikey' })
    expect(container.innerHTML.includes(secret)).toBe(false)
  })

  it('carries no em dash in what a member reads', () => {
    const src = readFileSync('src/components/chart/builder/MemberDataPanel.jsx', 'utf8')
    const ui = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    expect(ui.includes('—')).toBe(false)
  })
})
