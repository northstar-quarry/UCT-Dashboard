import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

let accountId = null
vi.mock('../hooks/useJ2Accounts', () => ({ default: () => ({ accounts: [{ id: 'a1', name: 'Main' }, { id: 'a2', name: 'IRA' }] }) }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId }) }))
vi.mock('../lib/calendar', async (importOriginal) => ({ ...(await importOriginal()), todayET: () => '2026-12-28' }))
import GenerateReportModal from './GenerateReportModal'

const opened = vi.fn()
beforeEach(() => { accountId = null; opened.mockClear(); vi.stubGlobal('open', opened) })
afterEach(() => { vi.unstubAllGlobals() })
const choose = (label, name) => { fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${label}`) })); fireEvent.click(screen.getByRole('option', { name })) }
const main = () => screen.getByRole('button', { name: 'Generate report' })
const address = () => { const [url, target, how] = opened.mock.calls.at(-1); return { target, how, path: url.split('?')[0], ...Object.fromEntries(new URLSearchParams(url.split('?')[1])) } }

describe('GenerateReportModal', () => {
  it('is a dialog with a name, one × and a way out', () => {
    const onClose = vi.fn()
    render(<GenerateReportModal onClose={onClose} />)
    expect(screen.getByRole('dialog', { name: 'Generate report' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^close/i })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
    expect(opened).not.toHaveBeenCalled()
  })

  it('opens the report of this month with every part in a tab of its own', () => {
    const onClose = vi.fn()
    render(<GenerateReportModal onClose={onClose} />)
    fireEvent.click(main())
    expect(address()).toEqual({
      path: '/journal-2-0/report', target: '_blank', how: 'noopener,noreferrer', from: '2026-12-01', to: '2026-12-28', period: 'month',
      sections: 'summary,equity,dow,hourly,bySetup,bySymbol,daily,trades',
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('starts with the account the Journal shows, and sends what was picked', () => {
    accountId = 'a2'
    render(<GenerateReportModal />)
    choose('Period', 'Last month')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Every trade' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'By hour' }))
    fireEvent.click(main())
    expect(address()).toMatchObject({ from: '2026-11-01', to: '2026-11-30', period: 'last-month', account_id: 'a2', sections: 'summary,equity,dow,bySetup,bySymbol,daily' })
    choose('Account', 'All accounts')
    choose('Period', 'All time')
    fireEvent.click(main())
    expect(address()).not.toHaveProperty('account_id')
    expect(address()).not.toHaveProperty('from')
  })

  it('a report with nothing in it cannot be made, and says what is missing', () => {
    render(<GenerateReportModal />)
    for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box)
    expect(screen.getByText('Pick at least one.')).toBeInTheDocument()
    expect(main()).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Summary' }))
    expect(screen.queryByText('Pick at least one.')).toBeNull()
    expect(main()).toBeEnabled()
  })
})
