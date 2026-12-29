import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'

// MyRulesList uses the real useJournalRules hook over a fetch that answers with the account's rules.
import MyRulesList from './MyRulesList'
import { setFeatureFlag } from '../../featureFlags'

const RULES = [
  { id: 'r1', accountId: 'acc1', label: 'Always log a stop before entry', evidence: 'No stop: 8 trades, -$145.00 in all', sourceType: 'psychology', sourceId: 'no_stop', status: 'active' },
  { id: 'r2', accountId: 'acc1', label: 'Never add to a loser', evidence: null, sourceType: 'psychology', sourceId: 'added_to_loser', status: 'active' },
]

let rules
let dismissOk
beforeEach(() => {
  localStorage.clear() // makeRule flag → default ON
  rules = RULES
  dismissOk = true
  globalThis.fetch = vi.fn(async (url, opts) => {
    if (opts?.method === 'POST') {
      if (!dismissOk) return { ok: false, status: 500, json: async () => ({ detail: 'boom' }) }
      rules = rules.filter((r) => !String(url).includes(`/${r.id}/`))
      return { ok: true, json: async () => ({ ...RULES[0], status: 'dismissed' }) }
    }
    return { ok: true, json: async () => rules }
  })
})

const open = (props = {}) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MyRulesList accountId="acc1" {...props} /></SWRConfig>,
)
const posts = () => globalThis.fetch.mock.calls.filter(([, o]) => o?.method === 'POST')
const listed = () => screen.queryAllByRole('listitem').map((li) => li.textContent)
const press = (name) => fireEvent.click(screen.getByRole('button', { name }))

describe('MyRulesList', () => {
  it('lists the active rules with what each came from, its amount masked in privacy mode', async () => {
    open()
    await screen.findByRole('list', { name: 'My rules' })
    expect(listed()).toEqual(['Always log a stop before entryNo stop: 8 trades, -$145.00 in all', 'Never add to a loser'])
    expect(screen.getByText(/\$145\.00/)).toHaveAttribute('data-private')
  })

  it('asks before it dismisses a rule, and "Keep" or "Cancel" leaves it as it is', async () => {
    open()
    await screen.findByRole('list', { name: 'My rules' })
    press('Dismiss rule: Always log a stop before entry')
    const asked = screen.getByRole('dialog')
    expect(within(asked).getByText('Dismiss this rule?')).toBeInTheDocument()
    expect(asked.textContent).toContain('“Always log a stop before entry” leaves your rules and your checklist.')
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(listed()).toHaveLength(2)
    expect(posts()).toEqual([])
  })

  it('after the question the rule goes, and the server is told which one', async () => {
    open()
    await screen.findByRole('list', { name: 'My rules' })
    press('Dismiss rule: Always log a stop before entry')
    press('Dismiss the rule')
    await waitFor(() => expect(listed()).toEqual(['Never add to a loser']))
    expect(posts().map(([url]) => url)).toEqual(['/api/j2/rules/r1/dismiss'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a dismissal that did not reach the server is said, and the rule is back', async () => {
    dismissOk = false
    open()
    await screen.findByRole('list', { name: 'My rules' })
    press('Dismiss rule: Always log a stop before entry')
    press('Dismiss the rule')
    expect(await screen.findByRole('alert')).toHaveTextContent('That rule could not be dismissed. Try again.')
    await waitFor(() => expect(listed()).toHaveLength(2))
  })

  it('a failed read says so with Try again, never that there are none', async () => {
    let fail = true
    globalThis.fetch = vi.fn(async () => (fail ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, json: async () => RULES }))
    open({ fromMistakes: true })
    expect(await screen.findByText("Couldn't load your rules.")).toBeInTheDocument()
    expect(screen.queryByText(/None yet/)).toBeNull()
    fail = false
    press('Try again')
    await screen.findByRole('list', { name: 'My rules' })
  })

  it('no rules: where one comes from, only beside mistakes that could become one', async () => {
    rules = []
    const { unmount, container } = open()
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(container.textContent).toBe(''))
    unmount()
    open({ fromMistakes: true })
    expect(await screen.findByText('None yet. “Make it a rule”, beside a mistake, turns it into one.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Dismiss rule/ })).toBeNull()
  })

  it.each([['the makeRule switch is off', () => setFeatureFlag('makeRule', false), {}], ['no single account is chosen', () => {}, { accountId: null }]])('draws nothing and asks nothing of the server while %s', (_, before, props) => {
    before()
    const { container } = open(props)
    expect(container.textContent).toBe('')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('renders no emoji (all iconography via UIcon)', async () => {
    const { container } = open()
    await screen.findByText('Always log a stop before entry')
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})
