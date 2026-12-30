import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

// The hub is the list of sections and the one that is open. Each section has a test of its own; here it is a word, so
// this file says which one is mounted, when, and with what.
vi.mock('./PlaybookSection', () => ({ default: () => <div>Playbook mounted</div> }))
vi.mock('../analytics/AnalyticsSection', () => ({ default: () => <div>Analytics mounted</div> }))
vi.mock('../metrics/MetricsDashboard', () => ({ default: ({ apiParams }) => <div>Metrics mounted for {JSON.stringify(apiParams)}</div> }))
vi.mock('../analytics/RiskExitsSection', () => ({ default: ({ data, risk, rFrom }) => <div>Exits mounted with {JSON.stringify([data, risk, rFrom])}</div> }))
vi.mock('./EdgeScoreCard', () => ({ default: ({ edge, tradeCount }) => <div>Edge mounted with {edge.score} of {tradeCount}</div> }))
vi.mock('./PsychologySection', () => ({ default: ({ accountId }) => <div>Psychology mounted for {String(accountId)}</div> }))
vi.mock('./DisciplineRecord', () => ({ default: ({ accountId }) => <div>Discipline mounted for {String(accountId)}</div> }))
vi.mock('./RegimeSection', () => ({ default: () => <div>Backdrop mounted</div> }))
vi.mock('./VerdictScorecard', () => ({ default: ({ accountId }) => <div>Verdicts mounted for {String(accountId)}</div> }))
vi.mock('../../hooks/useScope', () => ({ default: () => ({ apiParams: { setups: 'VCP' } }) }))
let selectedAccount = 'acc1'
vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: selectedAccount }) }))
const off = new Set()
vi.mock('../../featureFlags', () => ({ useFeatureFlag: (name) => !off.has(name) }))

// P2 Tier 3 Task 6: the winners checklist is a lazy leaf. Mocked so the hub's gate and its lazy
// mount are tested here; the panel's own behaviour is ChecklistFromWinners.test.jsx.
let winnersThrows = false
let winnersMounts = 0
vi.mock('./ChecklistFromWinners', async () => {
  const { useState } = await import('react')
  return {
    default: function Winners({ accountId }) {
      const [instance] = useState(() => { winnersMounts += 1; return winnersMounts })
      if (winnersThrows) throw new Error('chunk exploded')
      return <div>Winners mounted for {String(accountId)} (instance {instance})</div>
    },
  }
})

import InsightsHub, { SECTION_FAILED_TEXT } from './InsightsHub'
import { TIER3_FLAG } from '../../lib/tier3Flag'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'

function LocationProbe() {
  return <div data-testid="loc">{useLocation().search}</div>
}
const analytics = { tradeCount: 42, edgeScore: { score: 1.234 }, exitQuality: { a: 1 }, risk: { b: 2 }, rSources: { trueR: 3, maxRisk: 4 } }
const page = (route = '/journal') => (
  <MemoryRouter initialEntries={[route]}>
    <InsightsHub analytics={analytics} />
    <LocationProbe />
  </MemoryRouter>
)
const open = (route) => render(page(route))
const list = () => screen.getByRole('navigation', { name: 'Insights sections' })
const names = () => within(list()).getAllByRole('button').map((b) => b.textContent)
const go = (name) => fireEvent.click(within(list()).getByRole('button', { name }))
const current = () => within(list()).getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'page').map((b) => b.textContent)
const mounted = () => document.querySelector('[data-section]').textContent

beforeEach(() => {
  off.clear()
  winnersThrows = false
  winnersMounts = 0
  selectedAccount = 'acc1'
  __resetNotebookFlags()
})

describe('InsightsHub, the list of sections', () => {
  it('names every section once, in one list, and opens on the Playbook', () => {
    open()
    expect(names()).toEqual(['Playbook', 'Analytics', 'My metrics', 'Exits and risk', 'Edge score', 'Psychology', 'Market backdrop', 'Compass verdicts'])
    expect(current()).toEqual(['Playbook'])
    expect(mounted()).toBe('Playbook mounted')
  })

  it.each([
    ['Analytics', 'Analytics mounted'],
    ['My metrics', 'Metrics mounted for {"setups":"VCP"}'],
    ['Exits and risk', 'Exits mounted with [{"a":1},{"b":2},{"trueR":3,"maxRisk":4}]'],
    ['Edge score', 'Edge mounted with 1.234 of 42'],
    ['Psychology', 'Psychology mounted for acc1'],
    ['Market backdrop', 'Backdrop mounted'],
    ['Compass verdicts', 'Verdicts mounted for acc1'],
  ])('%s opens that section, and only that one is mounted', (name, words) => {
    open()
    go(name)
    expect(mounted()).toBe(words)
    expect(current()).toEqual([name])
  })

  it('where the list has no room one menu says which section is open and opens another', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Insights section: Playbook' }))
    expect(screen.getAllByRole('option').map((o) => o.textContent.replace('✓', ''))).toEqual(names())
    fireEvent.click(screen.getByRole('option', { name: 'Edge score' }))
    expect(mounted()).toBe('Edge mounted with 1.234 of 42')
    expect(screen.getByRole('button', { name: 'Insights section: Edge score' })).toBeInTheDocument()
  })

  it.each([['regime', 'Market backdrop', 'regime'], ['psychology', 'Psychology', 'psychology'], ['verdictScore', 'Compass verdicts', 'coach']])('with the %s switch off its section is not in the list, and a link to it opens the Playbook', (flag, name, key) => {
    off.add(flag)
    open(`/journal?ins=${key}`)
    expect(names()).not.toContain(name)
    expect(mounted()).toBe('Playbook mounted')
    expect(document.body.textContent).not.toMatch(/coming/i)
  })

  it('Discipline is offered while plans are graded', () => {
    open('/journal?ins=discipline').unmount()
    expect(document.body.textContent).toBe('')
    latchNotebookFlags({ notebook_plan_grading_enabled: true })
    open('/journal?ins=discipline')
    expect(names()).toEqual(['Playbook', 'Analytics', 'My metrics', 'Exits and risk', 'Edge score', 'Psychology', 'Discipline', 'Market backdrop', 'Compass verdicts'])
    expect(mounted()).toBe('Discipline mounted for acc1')
  })

  it('has no section with only buttons: the drafts of reviews are in Compass', () => {
    latchNotebookFlags({ notebook_review_drafts_enabled: true, notebook_plan_grading_enabled: true, [TIER3_FLAG]: true })
    open('/journal?ins=reviews')
    expect(names()).not.toContain('Reviews')
    expect(mounted()).toBe('Playbook mounted')
  })

  it('renders no emoji (all iconography via UIcon)', () => {
    const { container } = open()
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})

describe('InsightsHub, the open section in the address', () => {
  it('honors an initial ?ins= from the URL', () => {
    open('/journal?ins=regime')
    expect(mounted()).toBe('Backdrop mounted')
    expect(current()).toEqual(['Market backdrop'])
  })

  it('writes ?ins= and leaves ?j2tab= and every filter (sc_*) as they are', () => {
    open('/journal?j2tab=analytics&sc_setup=VCP&sc_v=1')
    go('Exits and risk')
    expect(Object.fromEntries(new URLSearchParams(screen.getByTestId('loc').textContent))).toEqual({ j2tab: 'analytics', sc_setup: 'VCP', sc_v: '1', ins: 'exit' })
  })
})

describe('InsightsHub, Checklist from my winners (P2 Tier 3 Task 6)', () => {
  const WINNERS = 'Checklist from my winners'

  it('the section is absent while the Tier 3 switch is off (default)', () => {
    open('/journal?ins=winners')
    expect(names()).not.toContain(WINNERS)
    // An ?ins=winners deep link with the switch off falls back to the default section.
    expect(mounted()).toBe('Playbook mounted')
  })

  it('with the switch on it is in the list, waits for its chunk and mounts the panel with the account', async () => {
    latchNotebookFlags({ [TIER3_FLAG]: true })
    open()
    go(WINNERS)
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(await screen.findByText('Winners mounted for acc1 (instance 1)')).toBeInTheDocument()
    expect(screen.queryByText('Playbook mounted')).not.toBeInTheDocument()
    expect(screen.getByTestId('loc').textContent).toContain('ins=winners')
  })

  it('switching account mounts a fresh panel (M2: nothing accepted for one account hides in another)', async () => {
    latchNotebookFlags({ [TIER3_FLAG]: true })
    const view = open('/journal?ins=winners')
    expect(await screen.findByText('Winners mounted for acc1 (instance 1)')).toBeInTheDocument()
    selectedAccount = 'acc2'
    view.rerender(page('/journal?ins=winners'))
    expect(await screen.findByText('Winners mounted for acc2 (instance 2)')).toBeInTheDocument()
  })

  it('a panel that cannot render says so in words, and the list still stands', async () => {
    latchNotebookFlags({ [TIER3_FLAG]: true })
    winnersThrows = true
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    open('/journal?ins=winners')
    const said = await screen.findByRole('alert')
    expect(said).toHaveTextContent(SECTION_FAILED_TEXT)
    expect(within(said).getByRole('button', { name: 'Reload the page' })).toBeInTheDocument()
    go('Playbook')
    expect(mounted()).toBe('Playbook mounted')
    spy.mockRestore()
  })
})
