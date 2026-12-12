import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('../widgets/DockProfile', () => ({ default: ({ sym }) => <div>profile {sym}</div> }))
vi.mock('../widgets/DockFinancials', () => ({ default: ({ sym }) => <div>financials {sym}</div> }))
vi.mock('../widgets/DockEarnings', () => ({ default: ({ sym }) => <div>earnings {sym}</div> }))
vi.mock('../widgets/DockOwnership', () => ({ default: ({ sym }) => <div>ownership {sym}</div> }))
vi.mock('../widgets/DockNews', () => ({ default: ({ sym, sentiment }) => <div>news {sym} {sentiment}</div> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))

import MobileCompanySheet from './MobileCompanySheet'
import MobileMoreSheet from './MobileMoreSheet'

describe('MobileCompanySheet: the desktop Company panel on a phone', () => {
  it('opens on Earnings, the reason a member opens it, for the chart symbol', () => {
    render(<MobileCompanySheet open sym="NVDA" onClose={() => {}} />)
    expect(screen.getByText('earnings NVDA')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Earnings' }).getAttribute('aria-selected')).toBe('true')
  })

  it('offers every desktop tab and switches between them', () => {
    render(<MobileCompanySheet open sym="RIO" onClose={() => {}} />)
    const names = screen.getAllByRole('tab').map(t => t.textContent)
    expect(names).toEqual(['Overview', 'Financials', 'Earnings', 'Ownership', 'News'])
    fireEvent.click(screen.getByRole('tab', { name: 'Financials' }))
    expect(screen.getByText('financials RIO')).toBeTruthy()
    expect(screen.queryByText('earnings RIO')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'News' }))
    expect(screen.getByText('news RIO all')).toBeTruthy()
  })

  it('renders nothing while closed', () => {
    render(<MobileCompanySheet open={false} sym="NVDA" onClose={() => {}} />)
    expect(screen.queryByText('earnings NVDA')).toBeNull()
  })
})

describe('the Tools sheet door', () => {
  it('leads with "Earnings and company info" and opens it', () => {
    const onOpenCompany = vi.fn()
    const onClose = vi.fn()
    render(<MobileMoreSheet open sym="NVDA" onClose={onClose} onOpenCompany={onOpenCompany} />)
    const row = screen.getByRole('button', { name: 'NVDA earnings and company info' })
    fireEvent.click(row)
    expect(onClose).toHaveBeenCalled()
    expect(onOpenCompany).toHaveBeenCalled()
  })

  it('shows no row when the host gives no door', () => {
    render(<MobileMoreSheet open sym="NVDA" onClose={() => {}} />)
    expect(screen.queryByRole('button', { name: 'NVDA earnings and company info' })).toBeNull()
  })
})

describe('the phone shell actually wires the company door', () => {
  // MobileChartsApp mounts a real chart and is not renderable here, so the wire is read from
  // source, as boardsDoor.wire.test.jsx does; the non-vacuity case proves the read sees doors.
  const fs = require('node:fs')
  const path = require('node:path')
  const app = fs.readFileSync(path.join(__dirname, 'MobileChartsApp.jsx'), 'utf8')

  it('mounts the sheet on its key and hands the Tools sheet an opener', () => {
    expect(app, 'the company sheet is never mounted').toContain('<MobileCompanySheet')
    expect(app, 'the Tools sheet is never handed an opener').toContain("onOpenCompany={() => setSheet('company')}")
    expect(app).toMatch(/open=\{sheet === 'company'\}/)
    const block = app.slice(app.indexOf('<MobileCompanySheet'), app.indexOf('<MobileCompanySheet') + 240)
    expect(block).toContain('sym={sym}')
  })

  it('NON-VACUITY · the same read finds the boards door', () => {
    expect(app).toContain("onOpenBoards={() => setSheet('boards')}")
  })
})
