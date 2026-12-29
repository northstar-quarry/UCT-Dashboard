// Cards that were only ever looked at empty. With something in them, each of these was wrong: a review squeezed to one
// word a line, a list drawn as one long heading, raw "# Trader Profile" markup, a folded "Notices · 1", a dead switch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { standAt } from '../../../testing/clock'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'

let RULES = []
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { id: 'a1' }, accounts: [], isLoading: false }) }))
vi.mock('../hooks/useJournalRules', () => ({ default: () => ({ rules: RULES, mutate: vi.fn() }) }))

import { BoardPartContext } from '../lib/tabHotkey'
import { renderMarkdown } from '../lib/coachMarkdown'
import { AuthContext } from '../../../context/AuthContext'
import CompassReview from '../components/CompassReview'
import ChatMessage from '../components/ChatMessage'
import CoachRows from '../components/CoachRows'
import EODRecap from '../components/EODRecap'
import KnowsYou from '../components/compass/KnowsYou'
import NoticesBox from '../components/notebook/NoticesBox'
import MyRulesBlock from '../components/notebook/blocks/MyRulesBlock'
import MyRulesPanel from '../surfaces/today/panels/MyRulesPanel'

standAt('2026-12-28T15:00:00Z')

const css = (f) => readFileSync(resolve(process.cwd(), 'src/pages/journal-2-0/board', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const page = (el, onBoard = true) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter>
    <AuthContext.Provider value={{ user: { id: 'u1' } }}><BoardPartContext.Provider value={onBoard}>{el}</BoardPartContext.Provider></AuthContext.Provider>
  </MemoryRouter></SWRConfig>)
const noop = () => {}
const realFetch = globalThis.fetch
beforeEach(() => { RULES = [] })
afterEach(() => { globalThis.fetch = realFetch })

// The shape the weekly prompt asks for (coach_prompts.py section 4): every list stands right under its heading.
const REVIEW = "# Week of 2026-12-14 — Compass's Review\n\nYou waited, and it paid **$842**.\n\n## Performance\n- Net P&L: +$842.10\n- Trades: 11 closed\n\n## This week's focus\nNo entries before 9:45."

describe('what Compass writes', () => {
  it('a list under its heading is a list', () => {
    const { container } = render(<div>{renderMarkdown(REVIEW)}</div>)
    expect([...container.querySelectorAll('h2')].map(n => n.textContent)).toEqual(['Performance', "This week's focus"])
    expect([...container.querySelectorAll('li')].map(n => n.textContent)).toEqual(['Net P&L: +$842.10', 'Trades: 11 closed'])
    expect([...container.querySelectorAll('p')].map(n => n.textContent)).toEqual(['You waited, and it paid $842.', 'No entries before 9:45.'])
    expect(container.querySelector('strong').textContent).toBe('$842')
  })
  it('a bullet over two lines stays one bullet, a rule draws nothing, and a hyphen in a sentence is not a list', () => {
    const { container } = render(<div>{renderMarkdown('- Waits for the\n  retest\n---\nLong-term - and patient')}</div>)
    expect([...container.firstChild.children].map(n => `${n.tagName} ${n.textContent}`)).toEqual(['UL Waits for the retest', 'P Long-term - and patient'])
  })
  it('a numbered list is a numbered list, and a sentence that wraps onto a number is not', () => {
    const { container } = render(<div>{renderMarkdown('## What did not\n1. Early entries\n2. Twice the cap\n\n3. No stop\n- A bullet\n\nYou took 14 and kept\n9. Good.')}</div>)
    expect([...container.firstChild.children].map(n => `${n.tagName}${n.getAttribute('start') || ''} ${[...n.querySelectorAll('li')].map(l => l.textContent).join('|') || n.textContent}`))
      .toEqual(['H2 What did not', 'OL1 Early entries|Twice the cap', 'OL3 No stop', 'UL A bullet', 'P You took 14 and kept\n9. Good.'])
  })
  it('the review names its week once, in words, and its buttons come after what they are about', () => {
    const { container } = page(<CompassReview alone review={{ id: 'r', body: REVIEW, week_start: '2026-12-14', created_at: '2026-12-20T13:05:00Z', feedback: 'helpful' }} onFeedback={noop} onRegenerate={noop} onForget={noop} />)
    expect(container.textContent.match(/Week of/g)).toHaveLength(1)
    expect(container.textContent).not.toContain('2026-12-14')
    const [head, , foot] = container.querySelector('article').children
    expect(head.querySelector('button')).toBeNull()              // six buttons beside the heading squeezed it to a word a line
    expect(within(foot).getByRole('button', { name: 'helpful' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(foot).getByRole('button', { name: 'thumbs down' })).toHaveAttribute('aria-pressed', 'false')
    expect(css('../components/CoachWriting.module.css')).toMatch(/\.foot \{ display: flex; flex-wrap: wrap/)
  })
  it('the recap reads the same way', () => {
    const { container } = page(<EODRecap alone recap={{ id: 'e', body: 'Three wins.', day: '2026-12-21', feedback: null }} onFeedback={noop} onRegenerate={noop} onForget={noop} />)
    expect(container.querySelector('header').textContent).toBe('Dec 21')
    expect(container.querySelector('header button')).toBeNull()
  })
  it('what it knows about the member is words, not a marked-up document', async () => {
    const doc = '# Trader Profile\n\n*Last updated: 2026-12-20 | Compass v1*\n\n---\n\n## Strengths\n- Waits for the retest'
    globalThis.fetch = vi.fn(async (u) => ({ ok: true, status: 200, json: async () => (String(u).endsWith('/coach/profile') ? { profile: doc } : { accounts: [] }) }))
    const { container } = page(<KnowsYou accountId="a1" />)
    expect(await screen.findByText('Updated Dec 20')).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/[#*]|---|Compass v1|Trader Profile/)
    expect(screen.getByRole('heading', { name: 'Strengths' })).toBeInTheDocument()
    expect(screen.getByRole('listitem').textContent).toBe('Waits for the retest')
  })
})

describe('notices', () => {
  const alerts = [{ id: 5, type: 'notebook_task_reminder', title: 'Tasks due', message: '2 tasks are due today', read: false, data: {} }]
  beforeEach(() => { globalThis.fetch = vi.fn(async (u) => ({ ok: true, status: 200, json: async () => (String(u).includes('alerts') ? alerts : { insights: [] }) })) })
  it('are open on a board: the card has the title already', async () => {
    const { container } = page(<NoticesBox />)
    expect(await screen.findByText('2 tasks are due today')).toBeVisible()
    expect(container.querySelector('details')).toBeNull()
    expect(container.textContent).not.toContain('Notices ·')
  })
  it('CONTROL: off a board they stay one folded line', async () => {
    const { container } = page(<NoticesBox />, false)
    await waitFor(() => expect(container.querySelector('details')).toBeTruthy())
    expect(container.querySelector('details').open).toBe(false)
  })
})

describe('my rules, read-only', () => {
  beforeEach(() => { RULES = [
    { id: 'r1', label: 'Never add to a loser', version: 1, status: 'active', beforeEntry: false },
    { id: 'r2', label: 'Wait 15 minutes', version: 3, changedAt: '2026-10-02T15:00:00Z', status: 'active', beforeEntry: true },
  ] })
  it('on a board: the words, no tick that cannot be turned, and a version only once it has changed', async () => {
    page(<MyRulesPanel accountId="a1" />)
    await screen.findByText('Never add to a loser')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getAllByRole('listitem').map(n => n.textContent)).toEqual(['Never add to a loser', 'Wait 15 minutesChecked before entry · v3 · changed Oct 2'])
  })
  it('off a board it reads the same', async () => {
    page(<MyRulesPanel accountId="a1" />, false)
    await screen.findByText('Never add to a loser')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getAllByRole('listitem').map(n => n.textContent)).toEqual(['Never add to a loser', 'Wait 15 minutesChecked before entry · v3 · changed Oct 2'])
  })
  it('CONTROL: in a note, where a rule can be changed, each has its tick and its version', () => {
    page(<MyRulesBlock params={{ which: 'active' }} editable />, false)
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    expect(screen.getByText('v1')).toBeInTheDocument()
  })
})

describe('what stands out', () => {
  it('its buttons move together, and go under the message before the message is a column of words', () => {
    page(<CoachRows onOpen={noop} items={[{ key: 'a', sev: 'danger', icon: 'noEntry', message: 'Two losses in ten minutes.', to: '/x', openLabel: 'Open Compass', action: { label: 'Dismiss', onClick: noop } }]} />)
    expect(screen.getByRole('button', { name: /Open Compass/ }).parentElement).toBe(screen.getByRole('button', { name: 'Dismiss' }).parentElement)
    const sheet = css('../components/CoachStrip.module.css')
    const rule = (sel) => sheet.split(`\n${sel} {`)[1].split('}')[0]
    expect(rule('.row')).toMatch(/flex-wrap: wrap/)
    expect(rule('.body')).toMatch(/flex: 1 1 min\(230px, calc\(100% - 26px\)\)/)
    expect(rule('.btns')).toMatch(/display: flex/)
  })
})

describe('a conversation with Compass', () => {
  const said = (over) => page(<ChatMessage message={{ id: 'm', role: 'assistant', content: 'Wait for 9:45.', ...over }} />).container
  it('says what it looked at in words, never in a code name', () => {
    const c = said({ tool_calls: ['get_setup_stats', 'analyze_time_of_day', 'set_a_plus_setups', 'mute_setup'].map((name) => ({ id: name, name })) })
    expect(within(c).getAllByRole('button').map(b => b.textContent)).toEqual(['Setup stats', 'Time of day'])      // what it changed stands apart, once it is done (ChatToolChip.test.jsx)
  })
  it('an answer it could not check says so in words; one it could says nothing', () => {
    expect(said({ metadata: { audit_passed: false } }).textContent).toContain('Some claims unverified')
    expect(said({}).textContent).toBe('CompassWait for 9:45.')
  })
  it('has no gold and no outlined box', () => {
    const c = said({ tool_calls: [{ id: 't', name: 'get_quote' }] })
    expect(c.innerHTML).not.toMatch(/201, ?168, ?76|--ut-gold|border: ?1px/)
    expect(css('../components/CoachWriting.module.css').split('.mine,')[1].split('.thumbs,')[0]).not.toMatch(/border:|gold/)
  })
})
