import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

// MakeRuleButton uses the real useJournalRules hook, so the POST body is the one the server gets. fetch answers the list of
// rules and the new rule.
import MakeRuleButton from './MakeRuleButton'
import { setFeatureFlag } from '../../featureFlags'

const flush = () => act(async () => {})
const SAVED = { id: 'r1', accountId: 'acc1', label: 'Always log a stop before entry', evidence: 'No stop: 8 trades, -$145.00 in all', sourceType: 'psychology', sourceId: 'no_stop', status: 'active' }

let list
let saveOk
beforeEach(() => {
  localStorage.clear() // makeRule flag → default ON
  list = []
  saveOk = true
  globalThis.fetch = vi.fn(async (_, opts) => {
    if (opts?.method !== 'POST') return { ok: true, json: async () => list }
    return saveOk ? { ok: true, json: async () => SAVED } : { ok: false, status: 500, json: async () => ({ detail: 'boom' }) }
  })
})

const draw = (props = {}) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MakeRuleButton mistake="no_stop" count={8} total={-145} accountId="acc1" {...props} />
  </SWRConfig>,
)
const make = (words = 'No stop') => screen.queryByRole('button', { name: `Make a rule from ${words}` })
const field = () => screen.getByRole('textbox', { name: 'Your rule' })
const post = () => globalThis.fetch.mock.calls.find(([, o]) => o?.method === 'POST')

describe('MakeRuleButton', () => {
  // "None yet. "Make it a rule", beside a mistake, turns it into one" (MyRulesList.jsx). Until 2026-12-31 it was seen only while the mouse stood on
  // the row, and whoever looked for it found an empty column.
  it('is always there to be seen: no part of its look waits for the mouse', async () => {
    draw()
    expect(make()).toHaveTextContent('Make it a rule')
    expect(make().className).toMatch(/^\S*quiet\S*$/)      // the look of every quiet button, and nothing of its own
    expect(readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/analytics/parts.module.css'), 'utf8')).not.toMatch(/opacity: 0/)
    await flush()
  })

  it('opens a window with the rule already worded and what it comes from', async () => {
    draw()
    fireEvent.click(make())
    expect(screen.getByRole('dialog', { name: 'Make a rule' })).toBeInTheDocument()
    expect(field()).toHaveValue('Always log a stop before entry')
    const from = screen.getByText(/^No stop: 8 trades, /)
    expect(from.textContent).toBe('No stop: 8 trades, -$145.00 in all')
    expect(within(from).getByText(/\$145\.00/)).toHaveAttribute('data-private')
    await flush()
  })

  it('saves the member’s own words with what they come from, closes and says so', async () => {
    const onCreated = vi.fn()
    draw({ onCreated })
    fireEvent.click(make())
    fireEvent.change(field(), { target: { value: '  No entry without a written stop ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }))
    expect(await screen.findByText('Rule saved.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onCreated).toHaveBeenCalledTimes(1)
    const [url, opts] = post()
    expect(url).toBe('/api/j2/accounts/acc1/rules')
    expect(JSON.parse(opts.body)).toMatchObject({ label: 'No entry without a written stop', evidence: 'No stop: 8 trades, -$145.00 in all', sourceType: 'psychology', sourceId: 'no_stop' })
  })

  it('a rule that did not save stays in the window with its words, and says so', async () => {
    saveOk = false
    const onCreated = vi.fn()
    draw({ onCreated })
    fireEvent.click(make())
    fireEvent.change(field(), { target: { value: 'My own words' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }))
    expect(await screen.findByText('The rule could not be saved. Your words are still here: try again.')).toBeInTheDocument()
    expect(field()).toHaveValue('My own words')
    expect(onCreated).not.toHaveBeenCalled()
    expect(screen.queryByText('Rule saved.')).toBeNull()
    fireEvent.input(field(), { target: { value: 'Other words' } })
    await waitFor(() => expect(screen.queryByText(/could not be saved/)).toBeNull())
  })

  it('a rule needs words', async () => {
    draw()
    fireEvent.click(make())
    fireEvent.change(field(), { target: { value: '   ' } })
    expect(screen.getByRole('button', { name: 'Save rule' })).toBeDisabled()
    fireEvent.submit(field().closest('form'))
    await flush()
    expect(post()).toBeUndefined()
  })

  it('a mistake of the member’s own is worded from its name, in words', async () => {
    draw({ mistake: 'some_new_tag', count: 1, total: -10 })
    fireEvent.click(make('Some new tag'))
    expect(field()).toHaveValue('Avoid: some new tag')
    expect(screen.getByText(/^Some new tag: 1 trade, /)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('some_new_tag')
    await flush()
  })

  it('a mistake that is a rule already says so, and cannot become one a second time', async () => {
    list = [SAVED]
    draw()
    expect(await screen.findByText('In my rules')).toBeInTheDocument()
    expect(make()).toBeNull()
  })

  it.each([['the makeRule switch is off', () => setFeatureFlag('makeRule', false), {}], ['no single account is chosen', () => {}, { accountId: null }]])('draws nothing and asks nothing of the server while %s', (_, before, props) => {
    before()
    const { container } = draw(props)
    expect(container.textContent).toBe('')
    expect(screen.queryByRole('button')).toBeNull()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('renders no emoji (all iconography via UIcon)', async () => {
    draw()
    fireEvent.click(make())
    expect(document.body.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
    await flush()
  })
})
