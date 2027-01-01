/**
 * The five Today panels (P4a Task 4): today's checklist, my rules, market regime, today's note, notices.
 *
 * Each panel is rendered with the REAL hooks it reads through (day detail, day-notes mutation, regime, notices),
 * over a stubbed `fetch`, so the tests see the requests a member's browser would make. Only the things a panel
 * does not own are replaced: the preference read, `openDailyNote`, the router's `navigate`, and the My rules
 * block (it has its own tests; here it is a probe that records what the panel handed it).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthContext } from '../../../../../context/AuthContext'
import { todayET } from '../../../lib/calendar'
import { DAILY_TEMPLATE_MISSING } from '../../../lib/dailyNote'

const { navigateSpy, openDailyNoteSpy, prefsRef, myRulesProbe } = vi.hoisted(() => ({
  navigateSpy: vi.fn(),
  openDailyNoteSpy: vi.fn(),
  prefsRef: { current: {} },
  myRulesProbe: vi.fn(),
}))

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useNavigate: () => navigateSpy }
})
vi.mock('../../../../../hooks/usePreferences', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, default: () => ({ prefs: prefsRef.current, setPref: vi.fn(), loading: false }) }
})
vi.mock('../../../lib/dailyNote', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, openDailyNote: openDailyNoteSpy }
})
vi.mock('../../../components/notebook/blocks/MyRulesBlock', () => ({
  default: (props) => {
    myRulesProbe(props)
    return <div data-testid="my-rules-block-probe">my rules block</div>
  },
}))

import ChecklistTodayPanel from './ChecklistTodayPanel'
import MyRulesPanel from './MyRulesPanel'
import RegimePanel from './RegimePanel'
import TodayNotePanel from './TodayNotePanel'
import { BoardPartContext } from '../../../lib/tabHotkey'
import NoticesPanel from './NoticesPanel'

const NO_ACCOUNT_LINE = 'Pick one account to see its rules.'
const TODAY = todayET()
const DAY_URL = `/api/j2/calendar/day/${TODAY}`

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

const DAY = {
  metrics: null,
  trades: [],
  strategies: { closed: [], expiring: [] },
  notes: {
    notes: 'The tape was thin after lunch.',
    prepNotes: 'Watch the open for a reclaim of yesterday\'s high.',
    midDayNotes: 'Stopped trading at 11.',
    recapNotes: 'Followed the plan, sized small.',
    attachments: [{ id: 'att1', name: 'chart.png' }],
    rules: [
      { id: 'r1', label: 'Waited for confirmation', checked: false },
      { id: 'r2', label: 'Sized at 1R', checked: true },
    ],
  },
}

let calls
function stubFetch(routes) {
  calls = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    const method = (init.method || 'GET').toUpperCase()
    calls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : undefined })
    for (const [match, answer] of routes) {
      if (match(u, method)) return typeof answer === 'function' ? answer(u, init) : answer
    }
    return json({})
  })
}

function mount(ui, { userId = 'u1' } = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: userId } }}>
        <MemoryRouter>{ui}</MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}

const account = { id: 'a1', name: 'Main', balanceSource: 'manual' }

beforeEach(() => {
  navigateSpy.mockReset()
  openDailyNoteSpy.mockReset()
  myRulesProbe.mockReset()
  prefsRef.current = {}
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('ChecklistTodayPanel', () => {
  it('renders today\'s rules from the day detail, and a tick is a day-notes write carrying the rules, not a note write', async () => {
    stubFetch([
      [(u, m) => m === 'GET' && u.startsWith(DAY_URL), () => json(DAY)],
      [(u, m) => m === 'PUT' && u === `${DAY_URL}/notes`, () => json({ rules: [] })],
    ])
    mount(<ChecklistTodayPanel account={account} accountId="a1" />)

    const first = await screen.findByLabelText('Waited for confirmation')
    expect(screen.getByLabelText('Sized at 1R')).toBeChecked()
    expect(first).not.toBeChecked()

    fireEvent.click(first)
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))

    const put = calls.find((c) => c.method === 'PUT')
    expect(put.url).toBe(`${DAY_URL}/notes`)
    expect(put.body.rules).toEqual([
      { id: 'r1', label: 'Waited for confirmation', checked: true },
      { id: 'r2', label: 'Sized at 1R', checked: true },
    ])
    // The checklist writes the day's rules, never a Notebook note.
    expect(calls.filter((c) => c.method !== 'GET').every((c) => c.url.startsWith('/api/j2/calendar/day/'))).toBe(true)
    expect(calls.some((c) => c.url.startsWith('/api/j2/notes'))).toBe(false)
  })

  // P4a final review I1. Today is the page a member keeps open all session and its copy of the day is read
  // once, so a tick must send ONLY the rules: the server keeps every key a PUT leaves out, and a narrative or an
  // attachment list this tab sent would be its (possibly hours-old) copy, written over what the member wrote
  // elsewhere since.
  it.each([
    ['a tick', async () => fireEvent.click(await screen.findByLabelText('Waited for confirmation'))],
    ['an add', async () => {
      fireEvent.change(await screen.findByLabelText('New item'), { target: { value: 'No trades before 9:45' } })
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    }],
    ['a remove', async () => fireEvent.click(await screen.findByRole('button', { name: 'Remove Sized at 1R' }))],
  ])('%s sends a PUT whose body is exactly { rules }, so it cannot overwrite the narrative or attachments', async (_, change) => {
    stubFetch([
      [(u, m) => m === 'GET' && u.startsWith(DAY_URL), () => json(DAY)],
      [(u, m) => m === 'PUT', () => json({ ...DAY.notes })],
    ])
    mount(<ChecklistTodayPanel account={account} accountId="a1" />)
    await change()
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))

    const puts = calls.filter((c) => c.method === 'PUT')
    expect(puts).toHaveLength(1)
    expect(Object.keys(puts[0].body)).toEqual(['rules'])
    expect(Array.isArray(puts[0].body.rules)).toBe(true)
  })

  it('a tick on a tab whose copy of the day is old sends nothing but the rules (the recap written elsewhere stands)', async () => {
    // The 08:00 tab: the recap was empty when it read the day.
    const stale = { ...DAY, notes: { ...DAY.notes, recapNotes: '', attachments: [] } }
    stubFetch([
      [(u, m) => m === 'GET' && u.startsWith(DAY_URL), () => json(stale)],
      [(u, m) => m === 'PUT', () => json({ ...DAY.notes })],
    ])
    mount(<ChecklistTodayPanel account={account} accountId="a1" />)
    fireEvent.click(await screen.findByLabelText('Waited for confirmation'))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    const { body } = calls.find((c) => c.method === 'PUT')
    expect('recapNotes' in body).toBe(false)
    expect('attachments' in body).toBe(false)
    expect('notes' in body || 'prepNotes' in body || 'midDayNotes' in body).toBe(false)
  })

  it('reads the day with the same account and basis the day page does: a broker account follows the member\'s basis preference', async () => {
    prefsRef.current = { j2_calendar_pnl_basis: JSON.stringify('closed') }
    stubFetch([[(u, m) => m === 'GET', () => json(DAY)]])
    mount(<ChecklistTodayPanel account={{ id: 'a1', name: 'Broker', balanceSource: 'snaptrade' }} accountId="a1" />)
    await screen.findByLabelText('Waited for confirmation')
    expect(calls[0].url).toBe(`${DAY_URL}?account_id=a1&basis=closed`)
  })

  it('a manual account reads the day on the closed basis', async () => {
    stubFetch([[(u, m) => m === 'GET', () => json(DAY)]])
    mount(<ChecklistTodayPanel account={account} accountId="a1" />)
    await screen.findByLabelText('Waited for confirmation')
    expect(calls[0].url).toBe(`${DAY_URL}?account_id=a1&basis=closed`)
  })

  it('waits while the day loads, with no field to write in', async () => {
    stubFetch([[(u, m) => m === 'GET', () => new Promise(() => {})]])
    mount(<ChecklistTodayPanel account={account} accountId="a1" />)
    expect(await screen.findByRole('status')).toHaveTextContent('Loading')
    expect(screen.queryByLabelText('New item')).not.toBeInTheDocument()
  })

  it('does not offer to write when the day could not be read (a write would put an empty rules list over the real one)', async () => {
    stubFetch([[(u, m) => m === 'GET', () => json({}, 500)]])
    mount(<ChecklistTodayPanel account={account} accountId="a1" />)
    expect(await screen.findByText("Couldn't load today's checklist.")).toBeInTheDocument()
    expect(screen.queryByLabelText('New item')).not.toBeInTheDocument()
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('after a failed read, "Try again" asks for the day again and shows the checklist when it answers', async () => {
    let answers = 0
    stubFetch([[(u, m) => m === 'GET' && u.startsWith(DAY_URL), () => { answers += 1; return answers === 1 ? json({}, 500) : json(DAY) }]])
    mount(<ChecklistTodayPanel account={account} accountId="a1" />)
    expect(await screen.findByText("Couldn't load today's checklist.")).toBeInTheDocument()
    const dayReads = () => calls.filter((c) => c.method === 'GET' && c.url.startsWith(DAY_URL))
    expect(dayReads()).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByLabelText('Waited for confirmation')).toBeInTheDocument()
    expect(dayReads()).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('offers the rules the member trades by for today\'s list, once, and adds them unticked beside what is there', async () => {
    stubFetch([
      [(u, m) => m === 'GET' && u.startsWith(DAY_URL), () => json(DAY)],
      [(u, m) => m === 'GET' && u.startsWith('/api/j2/accounts/a1/rules'), () => json([{ id: 'r1', label: 'Never chase' }, { id: 'r2', label: 'waited for confirmation' }])],
      [(u, m) => m === 'PUT', () => json({ ...DAY.notes })],
    ])
    mount(<ChecklistTodayPanel account={account} accountId="a1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add my rule to this list' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    const sent = calls.find((c) => c.method === 'PUT').body
    expect(Object.keys(sent)).toEqual(['rules'])
    expect(sent.rules.at(-1)).toMatchObject({ label: 'Never chase', checked: false })
    expect(sent.rules).toHaveLength(DAY.notes.rules.length + 1)
  })

  it('"Try again" is not offered while the day loads or once it has loaded', async () => {
    stubFetch([[(u, m) => m === 'GET' && u.startsWith(DAY_URL), () => json(DAY)]])
    mount(<ChecklistTodayPanel account={account} accountId="a1" />)
    await screen.findByLabelText('Waited for confirmation')
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  // P4a final review m4 (changed from "says the pick-an-account line and reads nothing"): day notes are keyed on
  // the member and the date, not on an account, and the day page shows the same checklist on All accounts. So
  // does Today: it reads the day with no account id, on the closed basis, and a tick writes the day's rules.
  it('on All accounts it shows today\'s checklist, read with no account id, and a tick writes the rules', async () => {
    stubFetch([
      [(u, m) => m === 'GET' && u.startsWith(DAY_URL), () => json(DAY)],
      [(u, m) => m === 'PUT', () => json({ ...DAY.notes })],
    ])
    mount(<ChecklistTodayPanel account={null} accountId={null} />)
    fireEvent.click(await screen.findByLabelText('Waited for confirmation'))
    expect(screen.queryByText(NO_ACCOUNT_LINE)).not.toBeInTheDocument()
    expect(calls[0].url).toBe(`${DAY_URL}?basis=closed`)
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    expect(calls.find((c) => c.method === 'PUT').url).toBe(`${DAY_URL}/notes`)
  })
})

describe('MyRulesPanel', () => {
  it('hands the My rules block the active rules, read-only', async () => {
    mount(<MyRulesPanel account={account} accountId="a1" />)
    expect(await screen.findByTestId('my-rules-block-probe')).toBeInTheDocument()
    const props = myRulesProbe.mock.calls.at(-1)[0]
    expect(props.params).toEqual({ which: 'active' })
    expect(props.editable).toBe(false)
    // in words: a tick box nobody can press is not drawn
    expect(props.plain).toBe(true)
  })

  it('a new rule can be written here, and a failed save says so and keeps the words', async () => {
    let ok = false
    stubFetch([
      [(u, m) => m === 'POST' && u === '/api/j2/accounts/a1/rules', () => (ok ? json({ id: 'r1', label: 'Never chase' }) : json({}, 500))],
      [(u) => u.startsWith('/api/j2/accounts/a1/rules'), () => json([])],
    ])
    mount(<MyRulesPanel account={account} accountId="a1" />)
    expect(screen.queryByLabelText('New rule')).not.toBeInTheDocument()   // the field comes when it is asked for
    fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }))
    const box = await screen.findByLabelText('New rule')
    expect(box).toHaveFocus()
    fireEvent.change(box, { target: { value: ' Never chase ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByText('The rule could not be saved. Try again in a moment.')).toBeInTheDocument()
    expect(box.value).toBe(' Never chase ')
    ok = true
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(box.value).toBe(''))
    expect(calls.filter((c) => c.method === 'POST').at(-1).body).toMatchObject({ label: 'Never chase', sourceType: 'manual' })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Add a rule' })).toBeInTheDocument()
  })

  it('with no account selected says exactly the pick-an-account line and mounts no block', () => {
    mount(<MyRulesPanel account={null} accountId={null} />)
    expect(screen.getByText(NO_ACCOUNT_LINE)).toBeInTheDocument()
    expect(screen.queryByTestId('my-rules-block-probe')).not.toBeInTheDocument()
  })
})

describe('RegimePanel', () => {
  it('shows the regime word for the id the payload names (amber is shown as Yellow)', async () => {
    stubFetch([[(u) => u === '/api/j2/regime', () => json({ regime: 'amber', score: 62, source: 'wire_data', asOf: '2026-10-17' })]])
    mount(<RegimePanel />)
    expect(await screen.findByText('Yellow')).toBeInTheDocument()
    expect(screen.getByText(`As of Oct 17${new Date().getFullYear() === 2026 ? '' : ', 2026'}`)).toBeInTheDocument()
    expect(screen.queryByText('Market regime is not available right now.')).not.toBeInTheDocument()
  })

  it('says that the read failed on a 500, names no regime, and asks again on a press', async () => {
    let answer = () => json({ detail: 'boom' }, 500)
    stubFetch([[(u) => u === '/api/j2/regime', () => answer()]])
    mount(<RegimePanel />)
    expect(await screen.findByText("Couldn't load the market regime.")).toBeInTheDocument()
    for (const word of ['Green', 'Yellow', 'Orange', 'Red']) expect(screen.queryByText(word)).not.toBeInTheDocument()
    answer = () => json({ regime: 'amber' })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Yellow')).toBeInTheDocument()
  })

  it('says it is not available when the payload names no regime, never a guessed one', async () => {
    stubFetch([[(u) => u === '/api/j2/regime', () => json({ regime: null, score: null, source: null, asOf: null })]])
    mount(<RegimePanel />)
    expect(await screen.findByText('Market regime is not available right now.')).toBeInTheDocument()
  })

  it('says it is not available for a regime id it has no word for', async () => {
    stubFetch([[(u) => u === '/api/j2/regime', () => json({ regime: 'constructor' })]])
    mount(<RegimePanel />)
    expect(await screen.findByText('Market regime is not available right now.')).toBeInTheDocument()
  })

  it('waits while the read is still in flight: neither a regime nor that there is none', () => {
    stubFetch([[(u) => u === '/api/j2/regime', () => new Promise(() => {})]])
    mount(<RegimePanel />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    for (const word of ['Green', 'Yellow', 'Orange', 'Red', 'Market regime is not available right now.']) expect(screen.queryByText(word)).not.toBeInTheDocument()
  })

  it('adds the regime\'s own reason line only when the payload carries one', async () => {
    stubFetch([[(u) => u === '/api/j2/regime', () => json({ regime: 'green', reason: 'Breadth is broad and trending.' })]])
    mount(<RegimePanel />)
    expect(await screen.findByText('Green')).toBeInTheDocument()
    expect(screen.getByText('Breadth is broad and trending.')).toBeInTheDocument()
  })
})

describe('the frame of a panel', () => {
  it('is a named card on a page, and only what is in it on a board: the widget says the name', async () => {
    stubFetch([[(u) => u === '/api/j2/regime', () => json({ regime: 'green' })]])
    const { unmount } = mount(<RegimePanel />)
    expect(within(screen.getByRole('region', { name: 'Market regime' })).getByText('Market regime')).toBeInTheDocument()
    unmount()
    const { container } = mount(<BoardPartContext.Provider value><RegimePanel /></BoardPartContext.Provider>)
    expect(await screen.findByText('Green')).toBeInTheDocument()
    expect(screen.queryByRole('region')).toBeNull()
    expect(container.textContent).toBe('Green')
  })
})

describe('TodayNotePanel on a board', () => {
  const onBoard = () => mount(<BoardPartContext.Provider value><TodayNotePanel /></BoardPartContext.Provider>)
  const DAILY = (u, m) => u.startsWith('/api/j2/notes/daily?') && m === 'GET'
  it('shows what the note says so far, read without making one', async () => {
    stubFetch([[DAILY, json({ note: { id: 'n1', lines: [{ text: 'Plan: wait for the reclaim', kind: 'heading' }, { text: 'NVDA over 140', kind: 'task', done: true }] } })]])
    onBoard()
    expect(await screen.findByText('Plan: wait for the reclaim')).toBeInTheDocument()
    expect(screen.getByText('NVDA over 140')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: "Open today's note" })).toBeInTheDocument()
    expect(calls.filter(c => c.url.includes('/notes')).map(c => [c.method, c.url])).toEqual([['GET', `/api/j2/notes/daily?date=${TODAY}`]])
    expect(openDailyNoteSpy).not.toHaveBeenCalled()
  })
  it('says when nothing is written yet, and offers to start', async () => {
    stubFetch([[DAILY, json({ note: null })]])
    onBoard()
    expect(await screen.findByText('Nothing written today yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: "Start today's note" })).toBeInTheDocument()
  })
  it('a failed read claims nothing: only the button is there', async () => {
    stubFetch([[DAILY, json({}, 500)]])
    onBoard()
    await waitFor(() => expect(calls.length).toBeGreaterThan(0))
    expect(screen.getByRole('button', { name: "Open today's note" })).toBeInTheDocument()
    expect(screen.queryByText('Nothing written today yet.')).toBeNull()
  })
  // Until 2026-12-31 a member who had written on the day's page in the calendar read "Nothing written today yet." here.
  it.each([
    ['nothing in the note', { note: null }, "Start today's note"],
    ['words in both', { note: { id: 'n1', lines: [{ text: 'NVDA over 140', kind: 'text' }] } }, "Open today's note"],
  ])('words on the day\'s page are one line that opens it: %s', async (_what, note, button) => {
    stubFetch([[DAILY, json(note)], [(u) => u.startsWith(DAY_URL), json(DAY)]])
    const Where = () => { const at = useLocation(); return <output>{at.pathname} {at.state?.from}</output> }
    mount(<><BoardPartContext.Provider value><TodayNotePanel /></BoardPartContext.Provider><Where /></>)
    const link = await screen.findByRole('link', { name: 'In the calendar: Watch the open for a reclaim of yesterday\'s high.' })
    expect(await screen.findByRole('button', { name: button })).toBeInTheDocument()
    expect(screen.queryByText('NVDA over 140') !== null).toBe(note.note !== null)
    expect(screen.queryByText('Nothing written today yet.')).toBeNull()
    fireEvent.click(link)
    expect(screen.getByRole('status')).toHaveTextContent(`/journal-2-0/calendar/${TODAY} /`)      // and the way back to the board
  })
  it('takes the first box with words in it, by its first line', async () => {
    const notes = { prepNotes: ' \n', midDayNotes: '', recapNotes: '\nWent well\nSized small', notes: 'Patient' }
    stubFetch([[DAILY, json({ note: null })], [(u) => u.startsWith(DAY_URL), json({ ...DAY, notes })]])
    onBoard()
    expect(await screen.findByRole('link', { name: 'In the calendar: Went well' })).toBeInTheDocument()
  })
  it.each([
    ['is on its way', () => new Promise(() => {})],
    ['could not be read', () => json({}, 500)],
  ])('while the day\'s page %s it does not say that nothing was written', async (_what, answer) => {
    stubFetch([[DAILY, json({ note: null })], [(u) => u.startsWith(DAY_URL), answer]])
    onBoard()
    expect(await screen.findByRole('button', { name: "Start today's note" })).toBeInTheDocument()
    await waitFor(() => expect(calls.some((c) => c.url.startsWith(DAY_URL))).toBe(true))
    expect(screen.queryByText('Nothing written today yet.')).toBeNull()
  })
  it('a checklist and pictures alone are no words', async () => {
    stubFetch([[DAILY, json({ note: null })], [(u) => u.startsWith(DAY_URL), json({ ...DAY, notes: { ...DAY.notes, notes: '', prepNotes: '', midDayNotes: '', recapNotes: '' } })]])
    onBoard()
    expect(await screen.findByText('Nothing written today yet.')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })
  it('CONTROL: off a board it asks for nothing', () => {
    stubFetch([])
    mount(<TodayNotePanel />)
    expect(calls).toEqual([])
  })
})

describe('TodayNotePanel', () => {
  it('one press opens today\'s note once and goes to the note the call returned', async () => {
    openDailyNoteSpy.mockResolvedValue({ note: { id: 'n42' }, created: false, templateMissing: false })
    mount(<TodayNotePanel />)
    fireEvent.click(screen.getByRole('button', { name: "Open today's note" }))
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(1))
    expect(openDailyNoteSpy).toHaveBeenCalledTimes(1)
    expect(navigateSpy.mock.calls[0][0]).toBe('/journal?j2tab=notebook&note=n42')
  })

  it('opens the note with the member\'s own daily template, as the Ctrl+Alt+D shortcut does', async () => {
    prefsRef.current = { notebook_daily_template: 'tpl7' }
    openDailyNoteSpy.mockResolvedValue({ note: { id: 'n1' } })
    mount(<TodayNotePanel />)
    fireEvent.click(screen.getByRole('button', { name: "Open today's note" }))
    await waitFor(() => expect(openDailyNoteSpy).toHaveBeenCalledTimes(1))
    // Final fix I1: with the plan seed, like every Notebook door that can make today's note.
    expect(openDailyNoteSpy.mock.calls[0][0]).toEqual({ templateId: 'tpl7', seedToday: true, door: 'journal_panel' })
  })

  // Fix round 1 (review finding 7): a NEW day's note lands in the Daily folder the server makes.
  // Today navigates away, so the sentence is queued for the Notebook to say when it opens.
  it('a NEW day’s note queues "Saved with your daily notes." for the Notebook; an existing one does not', async () => {
    sessionStorage.clear()
    openDailyNoteSpy.mockResolvedValue({ note: { id: 'n42' }, created: true, templateMissing: false })
    mount(<TodayNotePanel />)
    fireEvent.click(screen.getByRole('button', { name: "Open today's note" }))
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(1))
    const { takeQueuedNotebookNotice } = await import('../../../lib/dailyNote')
    expect(takeQueuedNotebookNotice({ noteId: 'n42' })).toBe('Saved with your daily notes.')
    expect(takeQueuedNotebookNotice({ noteId: 'n42' })).toBeNull()   // said once
    openDailyNoteSpy.mockResolvedValue({ note: { id: 'n42' }, created: false, templateMissing: false })
    fireEvent.click(screen.getByRole('button', { name: "Open today's note" }))
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(2))
    expect(takeQueuedNotebookNotice({ noteId: 'n42' })).toBeNull()
  })

  it('a rejected call shows the failure sentence and goes nowhere', async () => {
    openDailyNoteSpy.mockRejectedValue(new Error('daily note request failed (500)'))
    mount(<TodayNotePanel />)
    fireEvent.click(screen.getByRole('button', { name: "Open today's note" }))
    expect(await screen.findByText("Couldn't open today's note. Try again.")).toBeInTheDocument()
    expect(navigateSpy).not.toHaveBeenCalled()
  })

  it('a second press while the first is in flight does not open a second note', async () => {
    let release
    openDailyNoteSpy.mockReturnValue(new Promise((res) => { release = res }))
    mount(<TodayNotePanel />)
    const button = screen.getByRole('button', { name: "Open today's note" })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(openDailyNoteSpy).toHaveBeenCalledTimes(1)
    release({ note: { id: 'n9' } })
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(1))
  })
})

describe('TodayNotePanel: in flight, failure and a missing template', () => {
  const open = () => screen.getByRole('button', { name: "Open today's note" })

  it('while the request runs the button is disabled and aria-busy, and it comes back after', async () => {
    let release
    openDailyNoteSpy.mockReturnValue(new Promise((res) => { release = res }))
    mount(<TodayNotePanel />)
    expect(open()).not.toBeDisabled()
    expect(open()).not.toHaveAttribute('aria-busy', 'true')

    fireEvent.click(open())
    await waitFor(() => expect(open()).toBeDisabled())
    expect(open()).toHaveAttribute('aria-busy', 'true')

    release({ note: { id: 'n3' } })
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(open()).not.toBeDisabled())
    expect(open()).not.toHaveAttribute('aria-busy', 'true')
  })

  it('after a rejected call the guard has reset: a second tap asks again and opens the note', async () => {
    openDailyNoteSpy.mockRejectedValueOnce(new Error('daily note request failed (500)'))
    openDailyNoteSpy.mockResolvedValueOnce({ note: { id: 'n8' } })
    mount(<TodayNotePanel />)

    fireEvent.click(open())
    expect(await screen.findByText("Couldn't open today's note. Try again.")).toBeInTheDocument()
    await waitFor(() => expect(open()).not.toBeDisabled())

    fireEvent.click(open())
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(1))
    expect(openDailyNoteSpy).toHaveBeenCalledTimes(2)
    expect(navigateSpy.mock.calls[0][0]).toBe('/journal?j2tab=notebook&note=n8')
    expect(screen.queryByText("Couldn't open today's note. Try again.")).not.toBeInTheDocument()
  })

  it('when the chosen daily template is gone it says so, as the shortcut does, then opens the note on request', async () => {
    openDailyNoteSpy.mockResolvedValue({ note: { id: 'n5' }, created: true, templateMissing: true })
    mount(<TodayNotePanel />)
    fireEvent.click(open())

    expect(await screen.findByText(DAILY_TEMPLATE_MISSING)).toBeInTheDocument()
    expect(DAILY_TEMPLATE_MISSING).toBe("Your daily template no longer exists, so today's note started blank.")
    // The member reads the notice before leaving Today: nothing navigated yet.
    expect(navigateSpy).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Open the note' }))
    expect(navigateSpy).toHaveBeenCalledTimes(1)
    expect(navigateSpy.mock.calls[0][0]).toBe('/journal?j2tab=notebook&note=n5')
  })

  it('no notice and no extra button when the template is not missing', async () => {
    openDailyNoteSpy.mockResolvedValue({ note: { id: 'n6' }, created: false, templateMissing: false })
    mount(<TodayNotePanel />)
    fireEvent.click(open())
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(DAILY_TEMPLATE_MISSING)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open the note' })).not.toBeInTheDocument()
  })
})

describe('NoticesPanel', () => {
  const stubNotices = ({ alerts, insights }) => stubFetch([
    [(u) => u === '/api/alerts?limit=20', () => json(alerts)],
    [(u) => u === '/api/voice/insights', () => json({ insights })],
  ])

  it('with nothing to show renders nothing at all, not an empty card', async () => {
    stubNotices({ alerts: [], insights: [] })
    const { container } = mount(<NoticesPanel />)
    // NoticesBox has loaded and asked for both reads: only then is "nothing" a statement about it.
    await waitFor(() => expect(calls.map((c) => c.url)).toEqual(expect.arrayContaining(['/api/alerts?limit=20', '/api/voice/insights'])))
    await waitFor(() => expect(container.innerHTML).toBe(''))
    expect(screen.queryByRole('region')).not.toBeInTheDocument()
  })

  it('CONTROL: with a notice to show the same panel renders the box', async () => {
    stubNotices({
      alerts: [{ id: 5, type: 'notebook_task_reminder', title: 'Tasks due', message: '2 tasks are due today', read: false, data: {} }],
      insights: [],
    })
    const { container } = mount(<NoticesPanel />)
    expect(await screen.findByText('Tasks due')).toBeInTheDocument()
    expect(container.querySelector('[data-tour="home-notices"] summary')).toHaveTextContent(/^Notices 1$/)
  })
})
