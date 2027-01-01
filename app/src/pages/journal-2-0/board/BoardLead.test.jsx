// What comes before a board: nothing, unless there is something to say.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const now = vi.hoisted(() => ({ state: {}, report: { show: false, dismiss: () => {} }, prefs: {}, setPref: null, invalidated: 0 }))
vi.mock('../hooks/useTodayState', () => ({ default: () => now.state }))
vi.mock('../hooks/useFirstReport', () => ({ default: () => now.report }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: now.prefs, setPref: now.setPref }) }))
vi.mock('../components/DisciplineLockStrip', () => ({ default: ({ accountId }) => <p>{`lock ${accountId}`}</p> }))
vi.mock('../components/onboarding/FirstEdgeReport', () => ({ default: ({ onDismiss }) => <button onClick={onDismiss}>first report</button> }))
vi.mock('../components/ImportCsvModal', () => ({ default: ({ onConfirmed, onClose }) => <button onClick={() => { onConfirmed(3, 1); onClose() }}>import it</button> }))
vi.mock('../components/options/AddOptionStrategyModal', () => ({ default: () => null }))
vi.mock('../lib/invalidateJournal', () => ({ invalidateJournal: () => { now.invalidated += 1 } }))
import BoardLead, { NEW_BOARDS, REPORT_READY } from './BoardLead'
import { THE_FIGURES } from './boardWords'

const EMPTY = { zeroData: true, isLoading: false, failed: false, failures: [] }
const lead = (more) => <MemoryRouter><BoardLead accountId="a1" today onLogTrade={() => {}} {...more} /></MemoryRouter>
const draw = (more) => render(lead(more))
afterEach(() => { cleanup(); now.state = {}; now.report = { show: false, dismiss: () => {} }; now.prefs = {}; now.invalidated = 0 })

describe('what comes before a board', () => {
  it('offers the simpler starter boards once, on any board, with an answer either way', () => {
    now.state = {}
    const took = vi.fn(), kept = vi.fn()
    const a = draw({ today: false })
    expect(screen.queryByText(NEW_BOARDS)).toBeNull()
    a.unmount()
    draw({ today: false, offer: true, onTake: took, onKeep: kept })
    expect(screen.getByText(NEW_BOARDS)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use the new ones' }))
    expect([took.mock.calls.length, kept.mock.calls.length]).toEqual([1, 0])
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    expect([took.mock.calls.length, kept.mock.calls.length]).toEqual([1, 1])
  })
  it('is a lock on any board, and the first steps on Today only', () => {
    now.state = EMPTY
    const a = draw({ today: false })
    expect(screen.getByText('lock a1')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull()
    a.unmount()
    draw()
    expect(screen.getByRole('region', { name: 'Get started' })).toBeTruthy()
  })
  it('is nothing for a member with trades, while reading, and once closed', () => {
    for (const [state, prefs] of [[{ ...EMPTY, zeroData: false }, {}], [{ ...EMPTY, isLoading: true }, {}], [EMPTY, { journal_onboarding_dismissed: '1' }]]) {
      now.state = state; now.prefs = prefs
      const { container, unmount } = draw()
      expect(container.textContent).toBe('lock a1')
      unmount()
    }
  })
  it('opens the ways to log a trade under its own button, and the import; an import refreshes the whole Journal', async () => {
    now.state = EMPTY; now.setPref = vi.fn()
    const pressed = []
    draw({ onLogTrade: e => pressed.push(e.currentTarget) })
    fireEvent.click(screen.getByRole('button', { name: 'Log a trade' }))
    expect(pressed).toEqual([screen.getByRole('button', { name: 'Log a trade' })])
    fireEvent.click(screen.getByRole('button', { name: 'Import CSV' }))
    fireEvent.click(await screen.findByText('import it'))
    expect(now.invalidated).toBe(1)
    expect(screen.queryByText('import it')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close getting started' }))
    expect(now.setPref).toHaveBeenCalledWith('journal_onboarding_dismissed', '1')
  })
  it('says how many trades an import brought in, in the words of the bar\'s own import, also once the first steps are gone', async () => {
    now.state = EMPTY
    const page = draw()
    fireEvent.click(screen.getByRole('button', { name: 'Import CSV' }))
    fireEvent.click(await screen.findByText('import it'))
    expect(screen.getByRole('status').textContent).toBe('Imported 3 trades (1 skipped)')
    now.state = { ...EMPTY, zeroData: false }
    page.rerender(lead())
    expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Imported 3 trades (1 skipped)')
  })
  it('a read that failed is said, never "you have nothing"', () => {
    now.state = { ...EMPTY, zeroData: false, failed: true, failures: [{ what: 'your open positions', error: new Error('500') }] }
    draw()
    expect(screen.getByText("Couldn't load your open positions.")).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull()
  })
  describe('a board whose own figures could not be read', () => {
    const unread = (error, more) => ({ what: THE_FIGURES, error, retry: vi.fn(), ...more })
    const lines = () => screen.getAllByRole('status').map((l) => l.textContent)
    it('says it once above any board, with a way to ask again', () => {
      now.state = EMPTY
      const mine = unread(new Error('board: failed'))
      draw({ today: false, unread: mine })
      expect(lines()).toEqual(["Couldn't load this board's figures.Try again"])
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(mine.retry).toHaveBeenCalledTimes(1)
    })
    it('says that what stands there is from before, when there is something', () => {
      draw({ today: false, unread: unread(new Error('board: failed'), { stale: true }) })
      expect(lines()).toEqual(["Couldn't refresh this board's figures. What you see is from the last time it loaded.Try again"])
    })
    it('on Today: one sentence and one button with whatever else could not be read', () => {
      const positions = { what: 'your open positions', error: new Error('500'), retry: vi.fn() }, mine = unread(new Error('board: failed'))
      now.state = { ...EMPTY, zeroData: false, failed: true, failures: [positions, { what: 'your open options', error: null, retry: vi.fn() }] }
      draw({ unread: mine })
      expect(lines()).toEqual(["Couldn't load your open positions and this board's figures.Try again"])
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect([positions.retry, mine.retry].map((r) => r.mock.calls.length)).toEqual([1, 1])
    })
    it('a refusal that says why keeps its words; the rest of what comes before the board stays', () => {
      now.state = EMPTY
      draw({ unread: unread(Object.assign(new Error('board: busy'), { reason: 'Busy right now. Try again in a moment.' })) })
      expect(lines()).toEqual(['Busy right now. Try again in a moment.Try again'])
      expect(screen.getByRole('region', { name: 'Get started' })).toBeTruthy()
    })
  })
  it('the first edge report comes once a member has enough trades, until they close it', async () => {
    now.state = { ...EMPTY, zeroData: false }
    now.report = { show: true, dismiss: vi.fn() }
    const a = draw()
    // one line above the board, not a report longer than the screen
    expect(screen.getByText(REPORT_READY)).toBeTruthy()
    expect(screen.queryByText('first report')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Read it' }))
    fireEvent.click(await screen.findByText('first report'))
    expect(now.report.dismiss).toHaveBeenCalledTimes(1)
    a.unmount()
    draw()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(now.report.dismiss).toHaveBeenCalledTimes(2)
  })
})
