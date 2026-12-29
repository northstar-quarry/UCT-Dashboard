import { beforeEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

const s = vi.hoisted(() => ({ asked: null, forgot: null, account: null, settings: null, overview: null, heads: null, suggestions: null }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => s.account }))
vi.mock('../hooks/useJ2Accounts', () => ({ default: () => ({ accounts: [{ id: 'a1', name: 'Main' }, { id: 'a2', name: 'IRA', compassEnabled: false }, { id: 'a3', name: 'Swing' }] }) }))
vi.mock('../hooks/useJ2Settings', () => ({ default: () => ({ settings: s.settings, accountId: s.account.accountId }) }))
vi.mock('../hooks/useJ2CoachReviews', () => ({ default: () => ({ reviews: [] }) }))
vi.mock('../hooks/useJ2EODRecaps', () => ({ default: () => ({ recaps: [] }) }))
vi.mock('../hooks/useHandsFreeEodRecap', () => ({ default: () => {} }))
vi.mock('../hooks/useHandsFreeWeeklyReview', () => ({ default: () => {} }))
vi.mock('../hooks/useInterventions', () => ({ default: () => s.heads }))
vi.mock('../hooks/useProfileSuggestions', () => ({ default: () => s.suggestions }))
vi.mock('../hooks/useCompassOverview', () => ({ default: () => s.overview }))
vi.mock('../components/CompassChat', async () => {
  const { useImperativeHandle, useState } = await import('react')
  function Chat({ accountId, ref }) {
    const [openedFor] = useState(accountId)
    useImperativeHandle(ref, () => ({ ask: s.asked }))
    return <div data-opened-for={String(openedFor)}>Chat of {String(accountId)}</div>
  }
  return { default: Chat }
})
vi.mock('../board/CoachReads', async () => {
  const { default: useCardMenu } = await import('../lib/cardMenu')
  const forget = [{ label: 'Forget this review', run: () => s.forgot() }]
  function WeekReview() { return <div>The week{useCardMenu(forget) ? '' : ', with a menu of its own'}</div> }
  return { WeekReview, DayRecap: () => <div>The day</div>, TraderProfile: () => <div>About the member</div> }
})
import CompassTab from './CompassTab'
import { declarations, parseRules } from '../a11y/cssAudit'

const NOW = { week_to_date: { trade_count: 0 }, today: { trade_count: 0 }, this_weeks_focus: null, regime: null, recent_trade_reviews: [] }
beforeEach(() => {
  s.asked = vi.fn()
  s.account = { accountId: 'a1', isAllAccounts: false }
  s.settings = { compassEnabled: true }
  s.overview = { overview: NOW, isLoading: false, error: null, refresh: vi.fn() }
  s.heads = { interventions: [], dismiss: vi.fn() }
  s.suggestions = { suggestions: [], dismiss: vi.fn() }
})
const at = (path, more = null) => <MemoryRouter initialEntries={[path]}>{more}<CompassTab /></MemoryRouter>
const open = (path = '/journal/compass') => render(at(path))
const panel = () => screen.getByRole('tabpanel')

describe('CompassTab', () => {
  it('another account has a chat of its own: nothing that stood in the first one stays, least of all a question to be answered', () => {
    const { rerender } = open()
    s.account = { accountId: 'a3', isAllAccounts: false }
    rerender(at('/journal/compass'))
    expect(screen.getByText('Chat of a3')).toHaveAttribute('data-opened-for', 'a3')
  })

  it('what can be done with the part that is shown stands in one "…" at the end of the names, and goes with it', () => {
    s.forgot = vi.fn()
    open()
    const more = () => screen.queryAllByRole('button', { name: /^Options for/ })
    expect(more()).toHaveLength(0)
    fireEvent.click(screen.getByRole('tab', { name: 'Week in review' }))
    expect(panel().textContent).toBe('The week')
    expect(more().map((b) => b.getAttribute('aria-label'))).toEqual(['Options for Week in review'])
    expect(panel().contains(more()[0])).toBe(false)
    fireEvent.click(more()[0])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Forget this review' }))
    expect(s.forgot).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('tab', { name: 'Day recap' }))
    expect(more()).toHaveLength(0)
  })

  it('the chat, and beside it one part at a time', () => {
    open()
    expect(screen.getByText('Chat of a1')).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Now', 'Week in review', 'Day recap', 'About you'])
    expect(panel()).toHaveTextContent('Week so far')
    for (const [name, words] of [['Week in review', 'The week'], ['Day recap', 'The day'], ['About you', 'About the member']]) {
      fireEvent.click(screen.getByRole('tab', { name }))
      expect(panel().textContent).toBe(words)
      expect(panel()).toHaveAccessibleName(name)
      expect(screen.getAllByRole('tab', { selected: true }).map((t) => t.textContent)).toEqual([name])
    }
  })

  it('opens the part the address names, also when it is already open; what the member picks after that stands', () => {
    render(at('/journal/compass?part=week', <Link to="?part=day">Read recap</Link>))
    expect(panel()).toHaveAccessibleName('Week in review')
    fireEvent.click(screen.getByRole('tab', { name: 'About you' }))
    expect(panel()).toHaveAccessibleName('About you')
    fireEvent.click(screen.getByRole('link', { name: 'Read recap' }))
    expect(panel()).toHaveAccessibleName('Day recap')
    fireEvent.click(screen.getByRole('tab', { name: 'Now' }))
    fireEvent.click(screen.getByRole('link', { name: 'Read recap' }))
    expect(panel()).toHaveAccessibleName('Day recap')
  })
  it('an address that names nothing here opens how things stand now', () => {
    open('/journal/compass?part=nonsense')
    expect(panel()).toHaveAccessibleName('Now')
  })

  it('the arrow keys move between the parts, around the ends', () => {
    open()
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Now' }), { key: 'ArrowLeft' })
    expect(panel()).toHaveAccessibleName('About you')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'About you' }), { key: 'ArrowRight' })
    expect(panel()).toHaveAccessibleName('Now')
  })

  it('turned off for the account: that is all it says', () => {
    s.settings = { compassEnabled: false }
    const { container } = open()
    expect(container.textContent).toBe('Compass is turned off for this account. Turn it on in the menu at the top, under Account settings.')
  })

  it('All accounts says which ones it coaches, and only then', () => {
    const { unmount } = open()
    expect(document.body.textContent).not.toMatch(/Coaching across/)
    unmount()
    s.account = { accountId: null, isAllAccounts: true }
    s.settings = { compassEnabled: false }      // the first account's own setting says nothing about the others
    open()
    expect(screen.getByText('Coaching across every account: Main, Swing.')).toBeInTheDocument()
    expect(screen.getByText('Chat of null')).toBeInTheDocument()
  })

  it('on a narrow card the part under the chat takes its own height: the card grows with it, and nothing is cut', () => {
    const css = readFileSync(join(process.cwd(), 'src', 'pages', 'journal-2-0', 'components', 'compass', 'compass.module.css'), 'utf8')
    const [wide, narrow] = parseRules(css).filter((r) => r.selector.endsWith('.shown')).map((r) => Object.fromEntries(declarations(r).map((d) => [d.prop, d.value])))
    expect(wide).toMatchObject({ flex: '1 1 0', 'overflow-y': 'auto' })
    expect(narrow).toEqual({ flex: 'none', overflow: 'visible' })
  })

  it('while it loads there is no "No closed trades", and a failed read says so with Try again', () => {
    s.overview = { overview: undefined, isLoading: true, error: null, refresh: vi.fn() }
    const { unmount } = open()
    expect(within(panel()).getByRole('status')).toHaveTextContent('Loading')
    expect(panel().textContent).toBe('Loading')
    unmount()
    s.overview = { overview: undefined, isLoading: false, error: new Error('500'), refresh: vi.fn() }
    open()
    expect(within(panel()).getByText("Couldn't load how things stand.")).toBeInTheDocument()
    expect(panel().textContent).not.toMatch(/500|No closed trades/)
    fireEvent.click(within(panel()).getByRole('button', { name: 'Try again' }))
    expect(s.overview.refresh).toHaveBeenCalledTimes(1)
  })

  it('a heads-up comes first and can be put aside; one that could not is said', async () => {
    s.heads = { interventions: [{ id: 'i1', severity: 'warning', message: 'Slow down.' }], dismiss: vi.fn().mockRejectedValue(new Error('500')) }
    open()
    expect(panel().querySelector('li').textContent).toContain('Slow down.')
    fireEvent.click(within(panel()).getByRole('button', { name: 'Dismiss' }))
    expect(s.heads.dismiss).toHaveBeenCalledWith('i1')
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('It could not be dismissed. Try again.')
  })

  it('of a long list the newest three stand here, and how many more there are', () => {
    s.suggestions = { suggestions: ['One.', 'Two.', 'Three.', 'Four.', 'Five.'].map((suggestion, i) => ({ id: `s${i}`, suggestion })), dismiss: vi.fn() }
    open()
    expect(within(panel()).getAllByRole('listitem').map((li) => li.textContent).filter((t) => /^(One|Two|Three|Four|Five|And)/.test(t))).toEqual(['One.', 'Two.', 'Three.', 'And 2 more'])
  })

  it('what it would like to add is gone through in the chat, or dismissed after a question', async () => {
    s.suggestions = { suggestions: [{ id: 's1', suggestion: 'You size **up** after a win.' }, { id: 's2', suggestion: 'User marked weekly_review from 2026-12-12 as unhelpful', said: 'You marked a weekly review as not helpful on December 12.' }], dismiss: vi.fn().mockResolvedValue() }
    open()
    expect(within(panel()).getByRole('heading', { name: 'Compass would like to go through this with you' })).toBeInTheDocument()
    expect(within(panel()).getByText('up').tagName).toBe('STRONG')
    expect(within(panel()).getByText('You marked a weekly review as not helpful on December 12.')).toBeInTheDocument()
    expect(panel().textContent).not.toMatch(/weekly_review|2026-12-12/)
    s.asked.mockResolvedValueOnce('Compass is still answering. Try again when it has finished.')
    fireEvent.click(screen.getByRole('button', { name: 'Go through it in the chat' }))
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Compass is still answering. Try again when it has finished.')
    fireEvent.click(screen.getByRole('button', { name: 'Go through it in the chat' }))
    await waitFor(() => expect(within(panel()).queryByRole('alert')).toBeNull())
    expect(s.asked).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(s.suggestions.dismiss).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Dismiss this?' })).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(s.suggestions.dismiss.mock.calls.map(([id]) => id)).toEqual(['s1', 's2']))
  })
})
