import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

let answer
vi.mock('../../hooks/useVerdictScorecard', () => ({ default: () => answer }))
import VerdictScorecard from './VerdictScorecard'

// Go and Hold carry the trades taken, Skip the ones taken against it.
const FULL = {
  byVerdict: [
    { label: 'GO', taken: { n: 24, winRate: 0.62, avgR: 0.8, netPnl: 1240.5 } },
    { label: 'HOLD', taken: { n: 12, winRate: 0.5, avgR: 0.1, netPnl: 60 } },
    { label: 'SKIP', overridden: { n: 8, winRate: 0.25, avgR: -0.6, netPnl: -820 }, obeyed: 15 },
  ],
  coverage: { tradesWithVerdict: 44, tradesTotal: 60 },
  skipOverrideHeadline: { n: 8, lossRate: 0.75, losses: 6, decisive: 8, netPnl: -820 },
}
const NONE = {
  byVerdict: [
    { label: 'GO', taken: { n: 0, winRate: null, avgR: null, netPnl: 0 } },
    { label: 'HOLD', taken: { n: 0, winRate: null, avgR: null, netPnl: 0 } },
    { label: 'SKIP', overridden: { n: 0, winRate: null, avgR: null, netPnl: 0 }, obeyed: 0 },
  ],
  coverage: { tradesWithVerdict: 0, tradesTotal: 30 }, skipOverrideHeadline: null,
}
const open = (data, rest = {}) => {
  answer = { data, isLoading: false, error: null, allAccounts: false, refresh: vi.fn(), ...rest }
  return render(<VerdictScorecard accountId="acc1" apiParams={{}} />)
}
const rowOf = (name) => screen.getByRole('rowheader', { name: new RegExp(`^${name}`) }).closest('tr')
const cell = (row, label) => [...row.querySelectorAll('td')].find((td) => td.dataset.label === label)

beforeEach(() => { answer = null })

describe('VerdictScorecard', () => {
  it('has a row to a verdict, in words, with what those trades came to', () => {
    open(FULL)
    expect(screen.getAllByRole('rowheader').map((h) => h.firstChild.textContent)).toEqual(['Go', 'Hold', 'Skip'])
    expect(document.body.textContent).not.toMatch(/\bGO\b|\bHOLD\b|\bSKIP\b/)
    const go = rowOf('Go')
    expect(cell(go, 'Net P&L').textContent).toBe('+$1,240.50')
    expect(cell(go, 'Net P&L').querySelector('[data-private]')).not.toBeNull()
    expect(cell(go, 'Trades').textContent).toBe('24')
    expect(cell(go, 'Win rate').textContent).toBe('62%')
    expect(cell(go, 'Average R').textContent).toBe('+0.80R')
    expect(within(rowOf('Skip')).getByText('Taken against the verdict')).toBeInTheDocument()
  })

  it('under ten wins and losses the win rate is their count, where the server counts them', () => {
    const [go, hold, skip] = FULL.byVerdict
    open({ ...FULL, byVerdict: [go, hold, { ...skip, overridden: { ...skip.overridden, winCount: 2, lossCount: 6 } }] })
    expect(cell(rowOf('Skip'), 'Win rate').textContent).toBe('2 of 8')
  })

  it('says it where a verdict has too few trades to judge, and only there', () => {
    open(FULL)
    expect(within(rowOf('Skip')).getByText('Too few to judge')).toBeInTheDocument()
    expect(within(rowOf('Go')).queryByText('Too few to judge')).toBeNull()
  })

  it('leads with what going against a Skip came to, its amount masked in privacy mode', () => {
    open(FULL)
    const line = screen.getByRole('note')
    expect(line.textContent.replace(/\s+/g, ' ').trim()).toBe('You took 8 trades that Compass said to skip. 6 of them lost, for a result of -$820.00.')
    expect(line.querySelector('[data-private]').textContent).toBe('-$820.00')
  })

  it('all of them lost, one trade, none lost: each is a sentence', () => {
    const said = (h) => { const v = open({ ...FULL, skipOverrideHeadline: h }); const t = screen.getByRole('note').textContent.replace(/\s+/g, ' ').trim(); v.unmount(); return t }
    expect(said({ n: 3, losses: 3, netPnl: -90 })).toBe('You took 3 trades that Compass said to skip. All of them lost, for a result of -$90.00.')
    expect(said({ n: 4, losses: 0, netPnl: 300 })).toBe('You took 4 trades that Compass said to skip. None of them lost, for a result of +$300.00.')
    expect(said({ n: 1, losses: 1, netPnl: -40 })).toBe('You took 1 trade that Compass said to skip. It lost, for a result of -$40.00.')
    expect(said({ n: 1, losses: 0, netPnl: 40 })).toBe('You took 1 trade that Compass said to skip. It did not lose, for a result of +$40.00.')
  })

  it('no such trades: no such line, the rows stand', () => {
    open({ ...FULL, skipOverrideHeadline: null })
    expect(screen.queryByRole('note')).toBeNull()
    expect(screen.getAllByRole('rowheader')).toHaveLength(3)
  })

  it('says how many trades it stands on and how many were left alone', () => {
    open(FULL)
    expect(screen.getByText(/^You left 15 trades alone that Compass said to skip\. From the 44 of 60 closed trades you checked with Compass first\.$/)).toBeInTheDocument()
  })

  it('no trade with a verdict: how one gets there, never a row of zeros', () => {
    open(NONE)
    expect(screen.getByText(/^None of your trades has a verdict yet\. Press “Check with Compass” when you log an open position in shares/)).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
    expect(document.body.textContent).not.toMatch(/0%|\$0/)
  })

  it('all accounts: asks for one account', () => {
    open(null, { allAccounts: true })
    expect(screen.getByText('Verdicts are kept for each account. Choose one account to see them.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('while it loads and when it did not load it does not say that there are none', () => {
    const view = open(null, { isLoading: true })
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(document.body.textContent).not.toMatch(/No verdicts|None of your trades/)
    view.unmount()
    open(null, { error: new Error('500') })
    expect(screen.getByText("Couldn't load the verdicts.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/No verdicts|None of your trades/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(answer.refresh).toHaveBeenCalledTimes(1)
  })

  it('renders no emoji (all iconography via UIcon)', () => {
    const { container } = open(FULL)
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})
